import assert from 'node:assert/strict'
import test from 'node:test'
import {address,blank} from '../src/api.ts'
import {broadcastCounts,dispatchBroadcast,terminalClosed} from '../src/broadcast.ts'
import {broadcastFileName,broadcastReport,broadcastSummary} from '../src/broadcastReport.ts'

const header = '连接名,地址,结果,失败原因\r\n'
const target = (name,fields={})=>({
  id:'fixture-session',profile:{...blank,id:'fixture-profile',name,username:'demo',host:'web.invalid',...fields},
})
const summary = rows=>broadcastSummary(broadcastCounts(rows))
const txt = rows=>broadcastReport(rows,'txt',address)
const csv = rows=>broadcastReport(rows,'csv',address)

test('零结果的计数和成功率为零，两种格式均不生成空报告',()=>{
  assert.deepEqual(summary([]),{total:0,succeeded:0,failed:0,successPercent:0})
  assert.equal(txt([]),'')
  assert.equal(csv([]),'')
})

test('按完整结果计算成功率，三分之一向下、三分之二向上、半个百分点进位',()=>{
  for (const [succeeded,total,successPercent] of [[1,3,33],[2,3,67],[1,8,13],[7,8,88],[29,200,15]]) {
    const rows = Array.from({length:total},(_,i)=>({target:target('示例'+i),error:i<succeeded?undefined:terminalClosed}))
    assert.deepEqual(summary(rows),{total,succeeded,failed:total-succeeded,successPercent})
  }
})

test('全成功、全失败及空错误文案与面板的成败口径一致',()=>{
  const ok = [{target:target('甲')},{target:target('乙'),error:''}]
  const failed = ok.map(row=>({...row,error:terminalClosed}))
  assert.deepEqual(summary(ok),{total:2,succeeded:2,failed:0,successPercent:100})
  assert.deepEqual(summary(failed),{total:2,succeeded:0,failed:2,successPercent:0})
  assert.equal(csv(ok),header+'甲,demo@web.invalid:22,成功,\r\n乙,demo@web.invalid:22,成功,\r\n')
  assert.equal(txt(failed),'甲\tdemo@web.invalid:22\t失败\t终端连接已关闭\n乙\tdemo@web.invalid:22\t失败\t终端连接已关闭')
})

test('同一连接的多个标签按原顺序逐个保留，登录地址与面板一致',()=>{
  const web = target('网站')
  const rows = Object.freeze([
    {target:web},
    {target:target('数据库',{host:'2001:db8::5',username:'演示',port:2202}),error:terminalClosed},
    {target:{...web,id:'another-session'}},
    {target:target('备用',{host:'192.0.2.3',username:''})},
  ])
  assert.deepEqual(summary(rows),{total:4,succeeded:3,failed:1,successPercent:75})
  assert.equal(txt(rows),'网站\tdemo@web.invalid:22\t成功\t\n数据库\t演示@[2001:db8::5]:2202\t失败\t终端连接已关闭\n'+
    '网站\tdemo@web.invalid:22\t成功\t\n备用\t待填用户名@192.0.2.3:22\t成功\t')
  assert.equal(csv(rows),header+'网站,demo@web.invalid:22,成功,\r\n数据库,演示@[2001:db8::5]:2202,失败,终端连接已关闭\r\n'+
    '网站,demo@web.invalid:22,成功,\r\n备用,待填用户名@192.0.2.3:22,成功,\r\n')
})

test('真实调用 dispatchBroadcast 的模拟发送只透传本地错误，拒绝内容中的命令不进入报告',async()=>{
  const command = 'fixture-command-not-for-export'
  const targets = ['甲','乙','丙','丁'].map((name,i)=>({...target(name),id:String(i)}))
  const rows = await dispatchBroadcast(targets,command,true,async (id,data)=>{
    if (id==='0') throw Error('连接已断开')
    if (id==='1') throw '输入队列已满或连接已断开'
    if (id==='2') throw Error('raw-ipc '+data)
  },()=>{})
  const reasons = ['终端连接已关闭','输入队列已满或连接已断开','终端输入失败，请检查连接状态','']
  assert.deepEqual(txt(rows).split('\n').map(line=>line.split('\t')[3]),reasons)
  assert.deepEqual(csv(rows).slice(header.length,-2).split('\r\n').map(line=>line.split(',')[3]),reasons)
  for (const report of [txt(rows),csv(rows)]) {
    assert.ok(!report.includes(command))
    assert.ok(!report.includes('raw-ipc'))
  }
})

test('只选取四个报告字段，不序列化命令、会话、连接配置或额外错误信息',()=>{
  const command = 'fixture-hidden-command'
  const destination = {...target('示例',{group:'fixture-group',tags:['fixture-tag'],command}),command}
  const rows = [{target:destination,command,data:command,rawError:'fixture-detail',snippetName:'fixture-snippet'}]
  assert.equal(txt(rows),'示例\tdemo@web.invalid:22\t成功\t')
  assert.equal(csv(rows),header+'示例,demo@web.invalid:22,成功,\r\n')
})

test('TXT 对字段内的制表符和换行做可见转义，每目标一行，保留普通文本和公式符号',()=>{
  const rows = [
    {target:target('=甲\t乙\r\n丙\u0085丁\u2028戊\u2029己',{username:'测\t试'}),error:'演示\r失败\n原因'},
    {target:target('  "引号,🌊"  ')},
  ]
  assert.equal(txt(rows),'=甲\\t乙\\r\\n丙\\u0085丁\\u2028戊\\u2029己\t测\\t试@web.invalid:22\t失败\t演示\\r失败\\n原因\n'+
    '  "引号,🌊"  \tdemo@web.invalid:22\t成功\t')
})

test('CSV 以 CRLF 分行，逗号、双引号、CR 和 LF 留在各自的单元格中',()=>{
  const rows = [
    {target:target('  甲,"乙"  ',{username:'演"示'}),error:'保留\r\n换行\r和\n逗号,引号"'},
    {target:target('甲,乙')},
  ]
  assert.equal(csv(rows),header+'"  甲,""乙""  ","演""示@web.invalid:22",失败,"保留\r\n换行\r和\n逗号,引号"""\r\n'+
    '"甲,乙",demo@web.invalid:22,成功,\r\n')
})

test('CSV 对连接名、地址和原因逐格防公式注入，覆盖全角前缀及前导空白、格式和控制字符',()=>{
  for (const prefix of ['=','+','-','@','＝','＋','－','＠']) {
    for (const lead of ['','  ','\t','\uFEFF','\u200B \u3000','\u2060\u0001']) {
      const field = lead+prefix+'示例'
      const rows = [{target:target(field,{username:field}),error:field}]
      assert.equal(csv(rows),header+"'"+field+",'"+field+"@web.invalid:22,失败,'"+field+'\r\n')
    }
  }
})

test('CSV 先防公式再包裹引号，保护前导制表符、回车和换行，不改写中间的公式符号',()=>{
  for (const [name,expected] of [
    [' =SUM(1,"2")','"\' =SUM(1,""2"")"'],
    ['\t示例',"'\t示例"],['\r示例','"\'\r示例"'],['\n示例','"\'\n示例"'],
    ['甲,=乙','"甲,=乙"'],["'=示例","'=示例"],['甲=a+b-c@d','甲=a+b-c@d'],
  ]) assert.equal(csv([{target:target(name)}]),header+expected+',demo@web.invalid:22,成功,\r\n')
})

test('完整批次包含滚动区外的结果，长 Unicode 末项和失败原因不截断',()=>{
  const last = '长'.repeat(200)+'🌊'
  const rows = Array.from({length:100},(_,i)=>({target:target('连接'+i)}))
  rows.push({target:target(last),error:terminalClosed})
  assert.deepEqual(summary(rows),{total:101,succeeded:100,failed:1,successPercent:99})
  const lines = txt(rows).split('\n')
  assert.equal(lines.length,101)
  assert.equal(lines.at(-1),last+'\tdemo@web.invalid:22\t失败\t终端连接已关闭')
  const records = csv(rows).slice(header.length,-2).split('\r\n')
  assert.equal(records.length,101)
  assert.equal(records.at(-1),last+',demo@web.invalid:22,失败,终端连接已关闭')
})

test('文件名只用固定前缀、本地日期和对应扩展名，按纽约时间跨年',()=>{
  const previous = process.env.TZ
  try {
    process.env.TZ = 'America/New_York'
    assert.equal(broadcastFileName('txt',new Date('2027-01-01T04:59:59Z')),'harbor-broadcast-2026-12-31.txt')
    assert.equal(broadcastFileName('csv',new Date('2027-01-01T05:00:00Z')),'harbor-broadcast-2027-01-01.csv')
  } finally {
    if (previous===undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
})
