import assert from 'node:assert/strict'
import test from 'node:test'
import {sshConfigCsv,sshConfigFileName,sshConfigFilters,sshConfigSummary} from '../src/sshConfigSummary.ts'

const header = '名称,主机,端口,用户名,状态,警告数,行号\r\n'
function row(line,fields={}) {
  return Object.freeze({
    line,name:'demo-'+line,host:'host.invalid',port:22,username:'demo',
    requested:true,blocked:null,jump:null,key:false,aliases:[],warnings:[],...fields,
  })
}

const rows = Object.freeze([
  row(3,{key:true,aliases:['gate']}),
  row(8,{blocked:'连接名称重复'}),
  row(10,{blocked:'配置无效，已跳过',warnings:['端口无效']}),
  row(14,{requested:false}),
  row(17,{blocked:'地址、端口和用户名重复',warnings:['重复指令']}),
  row(21,{username:'',warnings:['用户名留空，使用前请编辑补填','已忽略此行']}),
  row(25,{blocked:'名称和登录目标均重复'}),
  row(30,{requested:false,blocked:'所需跳板机未勾选或不可导入，已跳过以免直连'}),
  row(32,{requested:false,warnings:['重复指令']}),
])
const totals = {all:9,ready:2,skipped:7,conflict:3,blocked:2,unselected:2,warned:4}

test('每行只归一个导入状态，含警告行独立计数，同一行多条警告只计一次',()=>{
  const {counts,matches} = sshConfigSummary(rows)
  assert.deepEqual(counts,totals)
  assert.deepEqual(matches.map(m=>m.status),[
    'ready','conflict','blocked','unselected','conflict','ready','conflict','blocked','unselected',
  ])
  assert.equal(counts.ready,rows.filter(r=>r.requested && !r.blocked).length)
  assert.equal(counts.skipped,counts.conflict+counts.blocked+counts.unselected)
})

test('状态与含警告筛选取交集，始终使用完整行计数、原始对象和原始下标',()=>{
  for (const [filter,all,warned] of [
    ['all',[0,1,2,3,4,5,6,7,8],[2,4,5,8]],
    ['ready',[0,5],[5]],
    ['conflict',[1,4,6],[4]],
    ['blocked',[2,7],[2]],
    ['unselected',[3,8],[8]],
  ]) {
    for (const warningsOnly of [false,true]) {
      const {counts,matches} = sshConfigSummary(rows,filter,warningsOnly)
      assert.deepEqual(counts,totals)
      assert.deepEqual(matches.map(m=>m.index),warningsOnly ? warned : all)
      for (const {row,index} of matches) assert.equal(row,rows[index])
    }
  }
})

test('只识别三种明确的重复阻止原因，跳板问题和其他含重复字样的诊断不算冲突',()=>{
  const cases = ['ProxyJump 别名对应多个连接，无法确定跳板机','ProxyJump 路径含循环引用，已跳过',
    '连接名称重复（其他原因）','第 7 行：端口无效，Port 须为 1–65535 的整数']
  const {counts,matches} = sshConfigSummary(cases.map((blocked,i)=>row(i+1,{blocked})),'conflict')
  assert.equal(counts.blocked,cases.length)
  assert.equal(counts.conflict,0)
  assert.deepEqual(matches,[])
})

test('自动重命名消除冲突并保留警告，清单使用最终名称',()=>{
  const renamed = row(8,{name:'demo-8 (1)',warnings:['连接名称重复，已从「demo-8」自动重命名']})
  assert.equal(sshConfigSummary([rows[1]]).counts.conflict,1)
  const {counts,matches} = sshConfigSummary([renamed],'ready',true)
  assert.deepEqual(counts,{all:1,ready:1,skipped:0,conflict:0,blocked:0,unselected:0,warned:1})
  assert.equal(sshConfigCsv(matches),header+'demo-8 (1),host.invalid,22,demo,可导入,1,8\r\n')
})

test('空预览与零匹配都只生成表头，零匹配保留完整统计',()=>{
  for (const filter of Object.keys(sshConfigFilters)) {
    const {counts,matches} = sshConfigSummary([],filter,true)
    assert.deepEqual(counts,{all:0,ready:0,skipped:0,conflict:0,blocked:0,unselected:0,warned:0})
    assert.deepEqual(matches,[])
    assert.equal(sshConfigCsv(matches),header)
  }
  const missing = sshConfigSummary(rows.slice(0,2),'conflict',true)
  assert.equal(missing.counts.all,2)
  assert.equal(missing.counts.conflict,1)
  assert.equal(sshConfigCsv(missing.matches),header)
})

test('CSV 按原顺序导出全部匹配行，区分四种状态，保留空用户名和实际警告条数',()=>{
  const {matches} = sshConfigSummary(rows,'all',true)
  assert.equal(sshConfigCsv(Object.freeze(matches)),header+
    'demo-10,host.invalid,22,demo,其他受阻,1,10\r\n'+
    'demo-17,host.invalid,22,demo,冲突,1,17\r\n'+
    'demo-21,host.invalid,22,,可导入,2,21\r\n'+
    'demo-32,host.invalid,22,demo,未勾选,1,32\r\n')
})

test('只写七个固定列，不读取认证、别名、跳板或预览标识，不写原始原因和警告',()=>{
  const item = {...row(5,{name:'示例',host:'2001:db8::1',port:2222,blocked:'内部原因',warnings:['内部警告']})}
  for (const field of ['key','keyPath','identityFile','privateKey','password','passphrase','token','aliases','jump']) {
    Object.defineProperty(item,field,{enumerable:true,get(){assert.fail('读取了额外字段 '+field)}})
  }
  assert.equal(sshConfigCsv(sshConfigSummary([item]).matches),header+'示例,2001:db8::1,2222,demo,其他受阻,1,5\r\n')
})

test('逗号、引号、单独的 CR 和 LF 以及 CRLF 保留在各自单元格中',()=>{
  const item = row(6,{name:'甲,"乙"\r\n丙',host:'one\rtwo',username:'a\nb'})
  assert.equal(sshConfigCsv(sshConfigSummary([item]).matches),
    header+'"甲,""乙""\r\n丙","one\rtwo",22,"a\nb",可导入,0,6\r\n')
})

test('三个自由文本列均在 CSV 转义前防公式，含全角前缀、空白、格式及控制字符',()=>{
  for (const prefix of ['=','+','-','@','＝','＋','－','＠','  =','\uFEFF+','\u200B-','\u3000@','\u0001 ＝','\t',' \u200B\t']) {
    const value = prefix+'示例'
    const item = row(7,{name:value,host:value,username:value})
    const safe = "'"+value
    assert.equal(sshConfigCsv(sshConfigSummary([item]).matches),
      header+[safe,safe,22,safe,'可导入',0,7].join(',')+'\r\n')
  }
})

test('前导回车换行和带引号逗号的公式都加单引号并正确包裹',()=>{
  const item = row(9,{name:' =SUM(1,"2")',host:'\r文本',username:'\n文本'})
  assert.equal(sshConfigCsv(sshConfigSummary([item]).matches),
    header+"\"' =SUM(1,\"\"2\"\")\",\"'\r文本\",22,\"'\n文本\",可导入,0,9\r\n")
})

test('保留普通文本的首尾空格、内部符号和已有单引号',()=>{
  const item = row(12,{name:'  dev=a+b-c@d  ',host:'dev-1.invalid',username:"'=示例"})
  assert.equal(sshConfigCsv(sshConfigSummary([item]).matches),
    header+"  dev=a+b-c@d  ,dev-1.invalid,22,'=示例,可导入,0,12\r\n")
})

test('跨页筛选后第 81 项指向原始第 162 行，清单包括所有页',()=>{
  const large = Array.from({length:162},(_,i)=>row(i+1,{requested:i%2===1}))
  const {counts,matches} = sshConfigSummary(large,'ready')
  assert.equal(counts.ready,81)
  assert.equal(matches[80].index,161)
  assert.equal(matches[80].row,large[161])
  const lines = sshConfigCsv(matches).split('\r\n')
  assert.equal(lines.length,83)
  assert.equal(lines[1],'demo-2,host.invalid,22,demo,可导入,0,2')
  assert.equal(lines[81],'demo-162,host.invalid,22,demo,可导入,0,162')
})

test('文件名使用本机日期，月日补零，纽约跨年按当地午夜切换',()=>{
  const previous = process.env.TZ
  try {
    process.env.TZ = 'America/New_York'
    assert.equal(sshConfigFileName(new Date(2026,2,7)),'harbor-ssh-config-2026-03-07.csv')
    assert.equal(sshConfigFileName(new Date('2027-01-01T04:59:59Z')),'harbor-ssh-config-2026-12-31.csv')
    assert.equal(sshConfigFileName(new Date('2027-01-01T05:00:00Z')),'harbor-ssh-config-2027-01-01.csv')
  } finally {
    if (previous===undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
})
