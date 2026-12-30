import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { blank } from '../src/api.ts'

// Resolve Vite's extensionless import so the tests use the application's real pinned().
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./api'?'./api.ts':id,ctx) }"
))
const {connectionSummary,connectionCsv,connectionFileName} = await import('../src/connectionSummary.ts')

const header = '名称,分组,标签,主机,端口,用户名,认证方式,跳板连接名,MCP 授权,收藏\r\n'
const pin = 'SHA256:'+'A'.repeat(43)
const server = (id,fields={})=>Object.freeze({
  ...blank,id,name:id,host:'demo.example.invalid',username:'demo',...fields,
})

test('零连接时所有计数为零，CSV 仅保留十列表头',()=>{
  assert.deepEqual(connectionSummary([]),{
    total:0,favorites:0,groups:0,tagged:0,viaJump:0,missingJumps:0,mcp:0,fixed:0,
  })
  assert.equal(connectionCsv([]),header)
})

test('按保存的连接逐条统计，同名、同地址、多标签和交错分组均不重复或漏计',()=>{
  const rows = Object.freeze([
    server('one',{name:'重复',group:'生产',tags:['Web','web'],favorite:true,jumpProfileId:'jump',mcp:true,auth:'key',fingerprint:pin}),
    server('two',{name:'重复',group:'测试',tags:['Web'],favorite:true}),
    server('jump',{group:'生产',auth:'key',fingerprint:pin}),
    server('old',{group:undefined,tags:undefined,jumpProfileId:undefined}),
  ])
  assert.deepEqual(connectionSummary(rows),{
    total:4,favorites:2,groups:3,tagged:2,viaJump:1,missingJumps:0,mcp:1,fixed:2,
  })
  const changed = [{...rows[0],favorite:false,mcp:false},...rows.slice(1)]
  assert.deepEqual(connectionSummary(changed),{...connectionSummary(rows),favorites:1,mcp:0})
})

test('分组区分大小写，缺失与空分组合并，自定义未分组单列，空白标签不计',()=>{
  const rows = ['A','a','A','未分组','','',undefined].map((group,i)=>
    server(String(i),{group,tags:['','   ']}))
  assert.equal(connectionSummary(rows).groups,4)
  assert.equal(connectionSummary(rows.slice(0,3)).groups,2)
  assert.equal(connectionSummary(rows).tagged,0)
})

test('固定指纹复用标准格式校验，按连接计数，MCP 只看授权开关',()=>{
  const fingerprints = [pin,pin,null,undefined,'',pin+'=',pin.slice(0,-1)+'B','格式异常']
  const rows = fingerprints.map((fingerprint,i)=>server(String(i),{fingerprint,mcp:i===2}))
  assert.equal(connectionSummary(rows).fixed,2)
  assert.equal(connectionSummary(rows).mcp,1)
})

test('跨组、逆序、多级跳板取直接引用的连接名，保留原序、重名和空用户名',()=>{
  const rows = Object.freeze([
    server('leaf',{name:'目标',group:'内部',tags:Object.freeze(['Web','华东']),host:'2001:db8::1',
      port:2200,username:'',auth:'key',jumpProfileId:'middle',mcp:true}),
    server('other',{name:'目标',favorite:true}),
    server('middle',{name:'中转',group:'入口',jumpProfileId:'outer'}),
    server('outer',{name:'外层',group:undefined,tags:undefined,auth:'key',favorite:true,mcp:true}),
  ])
  assert.equal(connectionSummary(rows).viaJump,2)
  assert.equal(connectionSummary(rows).missingJumps,0)
  assert.equal(connectionCsv(rows),header+
    '目标,内部,"Web,华东",2001:db8::1,2200,,私钥,中转,是,否\r\n'+
    '目标,,,demo.example.invalid,22,demo,密码,,否,是\r\n'+
    '中转,入口,,demo.example.invalid,22,demo,密码,外层,否,否\r\n'+
    '外层,,,demo.example.invalid,22,demo,私钥,,是,是\r\n')
})

test('相同失效 ID 按引用条数另计，跳板列留空，不按名称猜测或回填 ID',()=>{
  const rows = [
    server('a',{jumpProfileId:'gone'}),server('b',{jumpProfileId:'gone'}),
    server('c',{name:'gone',jumpProfileId:null}),server('d',{jumpProfileId:undefined}),
    server('e',{jumpProfileId:'a'}),
  ]
  const summary = connectionSummary(rows)
  assert.equal(summary.viaJump,3)
  assert.equal(summary.missingJumps,2)
  const lines = connectionCsv(rows).slice(header.length).trimEnd().split('\r\n')
  assert.deepEqual(lines.map(line=>line.split(',')[7]),['','','','','a'])
  const restored = [...rows,server('gone',{name:'恢复'})]
  assert.equal(connectionSummary(restored).missingJumps,0)
  assert.equal(connectionCsv(restored).split('\r\n')[1].split(',')[7],'恢复')
})

test('CSV 转义逗号、双引号、独立 CR 与 LF 及内嵌 CRLF，标签合在一列',()=>{
  const row = server('target',{name:'主机,"一"',group:'甲\r乙',tags:['前"端','数据库'],
    host:'a\nb',username:'运维\r\n值班',jumpProfileId:'jump'})
  assert.equal(connectionCsv([row,server('jump',{name:'跳,"板"'})]),header+
    '"主机,""一""","甲\r乙","前""端,数据库","a\nb",22,"运维\r\n值班",密码,"跳,""板""",否,否\r\n'+
    '"跳,""板""",,,demo.example.invalid,22,demo,密码,,否,否\r\n')
})

test('每个自由文本列均在 CSV 转义前防公式注入，包括跳板名和标签',()=>{
  const row = server('target',{name:'=1+2',group:'＋1',tags:['-2','普通'],host:'@x',username:'＝"a",1',jumpProfileId:'jump'})
  assert.equal(connectionCsv([row,server('jump',{name:'  +3'})]),header+
    '\'=1+2,\'＋1,"\'-2,普通",\'@x,22,"\'＝""a"",1",密码,\'  +3,否,否\r\n'+
    '\'  +3,,,demo.example.invalid,22,demo,密码,,否,否\r\n')
})

test('全半角公式、前导空白、不可见格式或控制字符，以及开头制表符与换行均受保护',()=>{
  for (const prefix of ['=','+','-','@','＝','＋','－','＠']) {
    for (const leading of ['','  ','\u00a0\u3000','\u200b\ufeff','\u0001\u2060 ']) {
      const name = leading+prefix+'1'
      assert.ok(connectionCsv([server('test',{name})]).startsWith(header+"'"+name+','))
    }
  }
  for (const name of ['\t普通',' \t普通','\r普通','\n普通']) {
    const expected = /[\r\n]/.test(name) ? '"\''+name+'"' : "'"+name
    assert.ok(connectionCsv([server('test',{name})]).startsWith(header+expected+','))
  }
  for (const name of ['服务-1','a@b',' x+y','x=1','以－开头']) {
    assert.ok(connectionCsv([server('test',{name})]).startsWith(header+name+','))
  }
})

test('导出只取十列，排除内部 ID、私钥路径、指纹、密码、口令、时间和额外字段',()=>{
  const row = server('internal-id',{name:'测试',auth:'key',keyPath:'/fake/private-path',fingerprint:pin,
    password:'fake-password',passphrase:'fake-passphrase',lastUsedAt:1234567890000,
    jumpProfileId:'missing-id',extra:'fake-extra'})
  const csv = connectionCsv([row])
  assert.equal(csv,header+'测试,,,demo.example.invalid,22,demo,私钥,,否,否\r\n')
  const columns = csv.split('\r\n',1)[0].split(',')
  for (const key of ['id','keyPath','fingerprint','password','passphrase','lastUsedAt','jumpProfileId','extra']) {
    assert.ok(!columns.includes(key),key)
    assert.ok(!csv.includes(String(row[key])),key)
  }
})

test('生成清单和解析跳板名均无需读取私密字段或使用记录',()=>{
  const jump = {...server('hop',{name:'入口',auth:'key'})}
  const target = {...server('node',{jumpProfileId:'hop'})}
  for (const row of [jump,target]) {
    for (const key of ['keyPath','fingerprint','password','passphrase','lastUsedAt']) {
      Object.defineProperty(row,key,{enumerable:true,get(){assert.fail('导出时读取了 '+key)}})
    }
  }
  assert.equal(connectionCsv([target,jump]),header+
    'node,,,demo.example.invalid,22,demo,密码,入口,否,否\r\n'+
    '入口,,,demo.example.invalid,22,demo,私钥,,否,否\r\n')
})

test('文件名取点击时的本机年月日，月日补零并保留闰日',()=>{
  assert.equal(connectionFileName(new Date(2026,0,2,0,1)),'harbor-connections-2026-01-02.csv')
  assert.equal(connectionFileName(new Date(2028,1,29,23,59)),'harbor-connections-2028-02-29.csv')
})
