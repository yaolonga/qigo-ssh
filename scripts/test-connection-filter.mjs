import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { blank } from '../src/api.ts'
import { serverSections, sortServers } from '../src/connectionList.ts'

// Resolve the same address() and groupLabel() imports as Vite.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./api'||id==='./connectionList'?id+'.ts':id,ctx) }"
))
const {allConnectionFilters,connectionScopeLabels,connectionScopes,filterConnections} = await import('../src/connectionFilter.ts')
const {connectionCsv,connectionSummary} = await import('../src/connectionSummary.ts')

const server = (id,fields={})=>Object.freeze({
  ...blank,id,name:id,host:'demo.example.invalid',username:'demo',...fields,
})
const rows = Object.freeze([
  server('one',{group:'生产',tags:['Web','核心'],favorite:true,jumpProfileId:'two',mcp:true}),
  server('two',{group:'测试',tags:['Web'],favorite:true}),
  server('three',{group:'生产',tags:['web'],jumpProfileId:'missing'}),
  server('four',{group:'测试',tags:['数据库'],mcp:true,favorite:false}),
  server('five'),
])
const counts = {all:5,favorite:2,jump:2,mcp:2}
const filter = (list,changes={})=>filterConnections(list,{...allConnectionFilters,...changes})
const ids = result=>result.matches.map(p=>p.id)

for (const [scope,label,expected] of [
  ['all','全部',['one','two','three','four','five']],
  ['favorite','收藏',['one','two']],
  ['jump','经跳板',['one','three']],
  ['mcp','MCP 已授权',['one','four']],
]) {
  test(label+'只限制可见行，保留原对象、输入顺序和全库计数',()=>{
    const result = filter(rows,{scope})
    assert.equal(connectionScopeLabels[scope],label)
    assert.deepEqual(ids(result),expected)
    assert.ok(result.matches.every(p=>rows.includes(p)))
    assert.equal(result.filtering,scope!=='all')
    assert.deepEqual(result.counts,counts)
  })
}

test('同名同地址逐条计数，多个范围重叠时与连接清单汇总一致',()=>{
  const list = [0,1,2,3,4,5,6,7].map(n=>server(String(n),{
    name:'同名',favorite:!!(n&1),jumpProfileId:n&2?'0':null,mcp:!!(n&4),
  }))
  const {total,favorites,viaJump,mcp} = connectionSummary(list)
  assert.deepEqual(connectionScopes,['all','favorite','jump','mcp'])
  for (const scope of connectionScopes) {
    const result = filter(list,{scope})
    assert.deepEqual(result.counts,{all:total,favorite:favorites,jump:viaJump,mcp})
    assert.equal(result.matches.length,result.counts[scope])
  }
})

test('跳板 ID 为空串、null、undefined 或缺失时均视为直连，保留多级和失效引用',()=>{
  const {jumpProfileId,...legacy} = server('legacy')
  const list = [legacy,server('empty',{jumpProfileId:''}),server('null',{jumpProfileId:null}),
    server('undefined',{jumpProfileId:undefined}),server('hop',{jumpProfileId:'legacy'}),
    server('target',{jumpProfileId:'hop'}),server('broken',{jumpProfileId:'gone'})]
  const result = filter(list,{scope:'jump'})
  assert.deepEqual(ids(result),['hop','target','broken'])
  assert.equal(result.counts.jump,3)
  assert.equal(result.counts.jump,connectionSummary(list).viaJump)
})

test('MCP 仅依据已保存的开关，用户名、认证方式、指纹和跳板可用性不参与判断',()=>{
  const list = [
    server('pending',{mcp:true,username:'',auth:'password',jumpProfileId:'gone'}),
    server('key',{auth:'key',mcp:false}),
    server('missing',{mcp:undefined}),
  ]
  const result = filter(list,{scope:'mcp'})
  assert.deepEqual(ids(result),['pending'])
  assert.equal(result.counts.mcp,1)
})

test('范围、关键词、分组和标签必须命中同一连接，每次仅缺一项也排除',()=>{
  const common = {name:'Node',group:'Prod',tags:['Web','DB'],favorite:true}
  const list = [
    server('hit',common),
    server('scope',{...common,favorite:false}),
    server('query',{...common,name:'Other'}),
    server('group',{...common,group:'prod'}),
    server('tag',{...common,tags:['web','DB']}),
  ]
  const filters = {scope:'favorite',query:'  nOdE ',group:'group:Prod',tag:'Web'}
  const result = filter(list,filters)
  assert.deepEqual(ids(result),['hit'])
  assert.deepEqual(result.counts,{all:5,favorite:4,jump:0,mcp:0})
  for (const key of Object.keys(filters)) {
    assert.deepEqual(ids(filter(list,{...filters,[key]:allConnectionFilters[key]})),['hit',key])
  }
})

test('搜索保留名称加登录地址的连续字面匹配，支持 IPv6、端口与空用户名',()=>{
  const list = [
    server('first',{name:'Database 01',username:'Admin',host:'DB.example.invalid',port:2222}),
    server('second',{name:'中文.*[站]',username:'',host:'2001:db8::5',group:'开发',tags:['Web']}),
  ]
  for (const query of ['  daTaBase 01\t','aDmIn','DB.eXample','01 admin@db.example.invalid:2222']) {
    assert.deepEqual(ids(filter(list,{query})),['first'],query)
  }
  for (const query of ['中文','.*[站]','待填用户名@[2001:DB8::5]:22']) {
    assert.deepEqual(ids(filter(list,{query})),['second'],query)
  }
  for (const query of ['db01','数据库','开发','Web','first','.*db','admin 2222']) {
    assert.deepEqual(ids(filter(list,{query})),[],query)
  }
})

test('未分组与同名自定义组、全部分组各自独立，缺失标签可安全筛选',()=>{
  const list = [
    server('none',{group:undefined,tags:undefined}),server('empty'),
    server('named',{group:'未分组',tags:['Web']}),server('prefix',{group:'group:',tags:['web']}),
  ]
  assert.deepEqual(ids(filter(list,{group:'group:'})),['none','empty'])
  assert.deepEqual(ids(filter(list,{group:'group:未分组'})),['named'])
  assert.deepEqual(ids(filter(list,{group:'group:group:'})),['prefix'])
  const result = filter(list,{tag:'web'})
  assert.deepEqual(ids(result),['prefix'])
  assert.deepEqual([...result.groupOptions],[
    ['group:','未分组'],['group:未分组','未分组（自定义）'],['group:group:','group:'],
  ])
  assert.deepEqual([...result.tagOptions],['Web','web'])
})

test('零匹配仍可清除，所有下拉选项保留全库首次出现顺序，重置恢复全部',()=>{
  const result = filter(rows,{scope:'mcp',query:'one',group:'group:测试',tag:'Web'})
  assert.deepEqual(result.matches,[])
  assert.ok(result.filtering)
  assert.deepEqual(result.counts,counts)
  assert.deepEqual([...result.groupOptions.keys()],['group:生产','group:测试','group:'])
  assert.deepEqual([...result.tagOptions],['Web','核心','web','数据库'])
  const reset = filterConnections(rows,allConnectionFilters)
  assert.equal(reset.filtering,false)
  assert.deepEqual(reset.matches,rows)
  assert.deepEqual(reset.groupOptions,result.groupOptions)
  assert.deepEqual(reset.tagOptions,result.tagOptions)
})

test('单个条件即可启用清除，纯空白搜索与默认条件等价',()=>{
  assert.deepEqual(filter(rows,{query:' \n\t '}),filter(rows))
  for (const change of [{query:'none'},{group:'group:'},{tag:'web'},{scope:'jump'}]) {
    assert.equal(filter(rows,change).filtering,true)
  }
})

test('取消最后一条收藏后范围仍生效且可清除，计数随新列表更新',()=>{
  const before = [rows[0],rows[2]]
  const after = [{...rows[0],favorite:false},rows[2]]
  assert.deepEqual(ids(filter(before,{scope:'favorite'})),['one'])
  const result = filter(after,{scope:'favorite'})
  assert.deepEqual(result.matches,[])
  assert.equal(result.filtering,true)
  assert.deepEqual(result.counts,{all:2,favorite:0,jump:2,mcp:1})
  assert.deepEqual(filter(after).matches,after)
})

test('筛选保留跨组排名，续组共享匹配总数和折叠状态，清单保持原始行序',()=>{
  const list = Object.freeze([
    server('z',{group:'A',mcp:true}),server('a',{group:'B',mcp:true,lastUsedAt:20}),
    server('b',{group:'A',mcp:true,favorite:true}),server('hidden',{group:'A',lastUsedAt:30}),
  ])
  const result = filter(sortServers(list),{scope:'mcp'})
  assert.deepEqual(ids(result),['b','a','z'])
  const sections = collapsed=>serverSections(result.matches,new Set(collapsed))
    .map(s=>[s.name,s.continued,s.total])
  assert.deepEqual(sections([]),[['A',false,2],['B',false,1],['A',true,2]])
  assert.deepEqual(sections(['A']),[['A',false,2],['B',false,1]])
  assert.deepEqual(connectionCsv(list).trimEnd().split('\r\n').slice(1).map(line=>line.split(',')[0]),
    ['z','a','b','hidden'])
})

test('筛选与检索无需读取私钥路径、指纹或最近使用记录',()=>{
  const p = {...rows[0]}
  for (const key of ['keyPath','fingerprint','lastUsedAt']) {
    Object.defineProperty(p,key,{get(){assert.fail('读取了 '+key)}})
  }
  for (const scope of connectionScopes) assert.deepEqual(ids(filter([p],{scope,query:'demo@'})),['one'])
})

test('空数组下各范围均无结果，计数、分组和标签为空，非默认条件仍可清除',()=>{
  for (const scope of connectionScopes) {
    const result = filter([],{scope})
    assert.deepEqual(result.counts,{all:0,favorite:0,jump:0,mcp:0})
    assert.deepEqual(result.matches,[])
    assert.equal(result.groupOptions.size,0)
    assert.equal(result.tagOptions.size,0)
    assert.equal(result.filtering,scope!=='all')
  }
})
