import assert from 'node:assert/strict'
import test from 'node:test'
import {serviceCsv,serviceFileName,serviceSummary} from '../src/serviceExport.ts'
import {serviceList} from '../src/serviceList.ts'

const header = '单元名,加载状态,活动状态,子状态,描述\r\n'
const units = Object.freeze([
  ['gateway','loaded','active','running','同步入口'],
  ['z-sync','loaded','failed','failed','同步任务'],
  ['archive','masked','inactive','dead',''],
  ['once','loaded','active','exited','一次性任务'],
  ['queue','loaded','activating','start','队列'],
  ['a-sync','loaded','failed','dead','同步备份'],
  ['worker','loaded','deactivating','stop','后台任务'],
  ['reload','loaded','reloading','running','重载'],
].map(([name,load,active,sub,description])=>Object.freeze({name:name+'.service',load,active,sub,description})))
const totals = {all:8,running:1,failed:2,stopped:1,other:4,failedPercent:25}

test('沿用面板分类，active/exited 和过渡状态归其他，masked/inactive 归已停止',()=>{
  for (const [filter,indices] of [
    ['running',[0]],['failed',[1,5]],['stopped',[2]],['other',[3,4,6,7]],
  ]) {
    const {counts,matches} = serviceList(units,'',filter)
    assert.deepEqual(matches,indices.map(i=>units[i]))
    assert.deepEqual(serviceSummary(Object.freeze(counts)),totals)
  }
})

test('搜索叠加状态筛选只改变导出的行，汇总仍用全部服务',()=>{
  const {counts,matches} = serviceList(units,'  同步  ','failed')
  assert.deepEqual(serviceSummary(counts),totals)
  assert.equal(serviceCsv(Object.freeze(matches)),header+
    'z-sync.service,loaded,failed,failed,同步任务\r\n'+
    'a-sync.service,loaded,failed,dead,同步备份\r\n')
  const byName = serviceList(units,'ONCE','other')
  assert.deepEqual(serviceSummary(byName.counts),totals)
  assert.equal(serviceCsv(byName.matches),header+'once.service,loaded,active,exited,一次性任务\r\n')
})

test('失败占比以全部服务为分母，四舍五入到整数，覆盖半数边界及 0% 和 100%',()=>{
  for (const [failed,all,expected] of [
    [0,5,0],[1,3,33],[2,3,67],[1,6,17],[1,8,13],[29,200,15],[1,2048,0],[5,5,100],
  ]) {
    const counts = {all,running:all-failed,failed,stopped:0,other:0}
    assert.equal(serviceSummary(counts).failedPercent,expected,failed+'/'+all)
  }
})

test('空快照的汇总全为零，筛选无匹配仍有完整汇总，两者 CSV 均仅含表头',()=>{
  const empty = serviceList([],'','all')
  const missing = serviceList(units,'同步','stopped')
  assert.deepEqual(serviceSummary(empty.counts),{all:0,running:0,failed:0,stopped:0,other:0,failedPercent:0})
  assert.deepEqual(serviceSummary(missing.counts),totals)
  for (const {matches} of [empty,missing]) {
    assert.equal(matches.length,0)
    assert.equal(serviceCsv(matches),header)
  }
})

test('仅输出五个原始字段，保留空描述、内部符号和首尾空格',()=>{
  const row = Object.freeze({...units[0],name:'job@blue-1.service',description:'  甲=a+b-c@d  ',
    sessionId:'fake-session',extra:'未选字段'})
  assert.equal(serviceCsv([units[2],row]),header+
    'archive.service,masked,inactive,dead,\r\njob@blue-1.service,loaded,active,running,  甲=a+b-c@d  \r\n')
})

test('逗号、双引号、CR、LF、CRLF 正确转义，多行描述保留原文',()=>{
  const row = {name:'a,b.service',load:'a"b',active:'a\rb',sub:'a\nb',description:'甲,"乙"\r\n丙'}
  assert.equal(serviceCsv([row]),header+'"a,b.service","a""b","a\rb","a\nb","甲,""乙""\r\n丙"\r\n')
})

test('五列均先防公式再转义，公式中的逗号和引号保留在同一单元格',()=>{
  const row = {name:'-a.service',load:'+b',active:'@c',sub:'=d',description:' =SUM(1,"2")'}
  assert.equal(serviceCsv([row]),header+"'-a.service,'+b,'@c,'=d,\"' =SUM(1,\"\"2\"\")\"\r\n")
})

test('识别前导空白、格式字符和全角公式前缀，保留原有前导字符',()=>{
  for (const prefix of ['=','+','-','@','  \t=','\uFEFF+','\u200B-','\u3000@','＝','＋','－','＠']) {
    const description = prefix+'示例'
    assert.equal(serviceCsv([{...units[0],description}]),header+
      "gateway.service,loaded,active,running,'"+description+'\r\n')
  }
})

test('以制表符、回车或换行开头的文本也添加单引号，已加单引号的内容不重复处理',()=>{
  const row = {...units[0],load:'\t文本',active:'\r文本',sub:'\n文本',description:"'=示例"}
  assert.equal(serviceCsv([row]),header+"gateway.service,'\t文本,\"'\r文本\",\"'\n文本\",'=示例\r\n")
})

test('完整导出 2048 项，末项的长单元名、状态和多字节描述不截断',()=>{
  const rows = Array.from({length:2048},(_,i)=>({...units[0],name:'job-'+i+'.service'}))
  const name = 'x'.repeat(247)+'.service'
  const sub = 's'.repeat(64)
  const description = '文'.repeat(682)+'ab'
  rows[2047] = {...units[1],name,sub,description}
  const {counts,matches} = serviceList(rows,'','all')
  assert.deepEqual(serviceSummary(counts),{all:2048,running:2047,failed:1,stopped:0,other:0,failedPercent:0})
  const lines = serviceCsv(matches).split('\r\n')
  assert.equal(lines.length,2050)
  assert.equal(lines[2048],[name,'loaded','failed',sub,description].join(','))
  assert.equal(lines[2049],'')
})

test('文件名只带本机日历日期，月日补零，纽约跨年按当地午夜切换',()=>{
  process.env.TZ = 'America/New_York'
  assert.equal(serviceFileName(new Date(2026,0,3)),'harbor-services-2026-01-03.csv')
  assert.equal(serviceFileName(new Date('2027-01-01T04:59:59Z')),'harbor-services-2026-12-31.csv')
  assert.equal(serviceFileName(new Date('2027-01-01T05:00:00Z')),'harbor-services-2027-01-01.csv')
})
