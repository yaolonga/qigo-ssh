import assert from 'node:assert/strict'
import test from 'node:test'
import {journalCsv,journalFileName,journalSummary,journalText} from '../src/journalExport.ts'
import {journalLines,supportsJournal} from '../src/serviceList.ts'

const header = '时间（UTC）,消息\r\n'
const epoch = '1970-01-01T00:00:00.000Z'
const entry = (message,timestamp=0)=>Object.freeze({timestamp,message})
const linesFor = message=>journalLines([entry(message)],'')

test('没有级别字段，正文中的优先级、数字和级别名称均按普通消息计数',()=>{
  const messages = ['emerg','alert','crit','err','warning','notice','info','debug','<3>','0','7','INFO']
  const entries = messages.map(message=>entry(message))
  assert.deepEqual(journalSummary(entries),{distinct:12,repeated:0})
  assert.deepEqual(journalSummary([...entries,entry('err',3000)]),{distinct:12,repeated:1})
  assert.equal(journalCsv(linesFor('err')),header+epoch+',err\r\n')
})

test('按完整正文区分大小写和空格，跨时间戳、非连续的同文消息从第二次起算重复行',()=>{
  const entries = Object.freeze([
    entry('Sync'),entry('sync'),entry('Sync',111),entry(' Sync'),entry('Sync '),
    entry(''),entry('Sync'),entry('',222),entry('sync'),
  ])
  assert.deepEqual(journalSummary(entries),{distinct:5,repeated:4})
  assert.deepEqual(journalSummary([entry(''),entry(''),entry('')]),{distinct:1,repeated:2})
})

test('两种导出均使用当前搜索结果，保留乱序、重复和字面匹配，完整快照计数不变',()=>{
  const entries = Object.freeze([
    entry('WARN [a.b]',1234),entry('其他'),entry('Warn [a.b] 中文'),entry('WARN [a.b]',1234),
  ])
  const counts = {distinct:3,repeated:1}
  assert.deepEqual(journalSummary(entries),counts)
  const lines = Object.freeze(journalLines(entries,'  wArN [a.b]  '))
  const later = '1970-01-01T00:00:01.234Z'
  assert.equal(journalText(lines),later+' WARN [a.b]\n'+epoch+' Warn [a.b] 中文\n'+later+' WARN [a.b]')
  assert.equal(journalCsv(lines),header+later+',WARN [a.b]\r\n'+epoch+',Warn [a.b] 中文\r\n'+later+',WARN [a.b]\r\n')
  assert.equal(journalText(journalLines(entries,'00.000z 其')),epoch+' 其他')
  assert.equal(journalLines(entries,'  ').length,4)
  assert.deepEqual(journalSummary(entries),counts)
})

test('空快照和无匹配均无可导出的数据行，摘要区分两种情况',()=>{
  const entries = [entry('文字'),entry('文字',1000)]
  assert.deepEqual(journalSummary([]),{distinct:0,repeated:0})
  assert.deepEqual(journalSummary(entries),{distinct:1,repeated:1})
  for (const lines of [journalLines([],''),journalLines(entries,'.*')]) {
    assert.equal(lines.length,0)
    assert.equal(journalText(lines),'')
    assert.equal(journalCsv(lines),header)
  }
})

test('TXT 保留原文符号、反斜杠、Unicode、空消息与空格，不加 CSV 防公式前缀或额外字段',()=>{
  const message = '  =示例("甲,乙") \\n <b>⚓</b>  '
  const row = {...entry(message),sessionId:'fake-session',extra:'额外字段'}
  const lines = journalLines([row,entry('')],'')
  assert.equal(journalText(lines),epoch+' '+message+'\n'+epoch+' ')
  assert.equal(journalCsv(lines),header+epoch+',"\'  =示例(""甲,乙"") \\n <b>⚓</b>  "\r\n'+epoch+',\r\n')
})

test('TXT 将意外的换行和 Unicode 行、段分隔符显示为转义文本，每条恰好一行',()=>{
  const lines = journalLines([entry('甲\r\n乙\r丙\n丁\u2028戊\u2029己'),entry('末行')],'')
  assert.equal(journalText(lines),epoch+' 甲\\r\\n乙\\r丙\\n丁\\u2028戊\\u2029己\n'+epoch+' 末行')
})

test('CSV 以 UTC 毫秒时间和消息分列，保留首尾空格和正文内的日期、逗号、引号、CR 与 LF',()=>{
  const message = '  2026-01-01T00:00:00.001Z "甲,乙"\r\n丙\r丁\n戊  '
  const lines = journalLines([entry(message,Date.parse('2026-01-01T08:00:00.001+08:00'))],'')
  assert.equal(journalCsv(lines),header+'2026-01-01T00:00:00.001Z,"  2026-01-01T00:00:00.001Z ""甲,乙""\r\n丙\r丁\n戊  "\r\n')
  assert.equal(journalCsv(linesFor('正常消息 "引号"')),header+epoch+',"正常消息 ""引号"""\r\n')
  assert.equal(journalCsv(linesFor('甲,乙')),header+epoch+',"甲,乙"\r\n')
})

test('CSV 遇到缺少时间或分隔符的异常行时拒绝整批，避免错列或丢字',()=>{
  for (const invalid of ['',epoch,' 缺少时间']) {
    assert.throws(()=>journalCsv([...linesFor('正常'),invalid]),/时间或分隔符/)
  }
})

test('CSV 处理半角和全角公式前缀，跳过空白、BOM 和格式字符后仍会防护',()=>{
  for (const prefix of ['=','+','-','@','＝','＋','－','＠']) {
    for (const lead of ['','  ','\t','\uFEFF','\u200B \u3000','\u2060\t']) {
      const message = lead+prefix+'示例'
      assert.equal(journalCsv(linesFor(message)),header+epoch+",'"+message+'\r\n')
    }
  }
})

test('CSV 先防公式再转义，开头的制表符、回车、换行也受保护',()=>{
  for (const [message,expected] of [
    [' =SUM(1,"2")','"\' =SUM(1,""2"")"'],
    ['\t示例',"'\t示例"],['\r示例','"\'\r示例"'],['\n示例','"\'\n示例"'],
    ['正常,=示例','"正常,=示例"'],["'=示例","'=示例"],['甲=a+b-c@d','甲=a+b-c@d'],
  ]) assert.equal(journalCsv(linesFor(message)),header+epoch+','+expected+'\r\n')
})

test('500 行含长 Unicode 末行，无截断、去重或仅导出视口部分',()=>{
  const tail = '文'.repeat(5000)+'🌊'
  const entries = Array.from({length:500},(_,i)=>entry(i===499?tail:'重复消息',i))
  const lines = journalLines(entries,'')
  assert.deepEqual(journalSummary(entries),{distinct:2,repeated:498})
  const text = journalText(lines).split('\n')
  const csv = journalCsv(lines).split('\r\n')
  assert.equal(text.length,500)
  assert.equal(csv.length,502)
  assert.equal(text[499],'1970-01-01T00:00:00.499Z '+tail)
  assert.equal(csv[500],'1970-01-01T00:00:00.499Z,'+tail)
  assert.equal(csv[501],'')
})

test('文件名含服务单元和点击时的本地日期，纽约跨年与 UTC 不同步',()=>{
  const previous = process.env.TZ
  try {
    process.env.TZ = 'America/New_York'
    const name = 'Demo-1.2@blue.service'
    assert.equal(journalFileName(name,'txt',new Date('2027-01-01T04:59:59Z')),
      'harbor-journal-Demo-1.2@blue.service-2026-12-31.txt')
    assert.equal(journalFileName(name,'csv',new Date('2027-01-01T05:00:00Z')),
      'harbor-journal-Demo-1.2@blue.service-2027-01-01.csv')
  } finally {
    if (previous===undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
})

test('文件名替换冒号和路径字符，最长合法单元不挤掉日期和扩展名',()=>{
  const date = new Date(2026,0,3)
  const longest = 'x'.repeat(247)+'.service'
  assert.ok(supportsJournal(longest))
  assert.ok(supportsJournal('task@a:1.service'))
  assert.equal(journalFileName('task@a:1.service','csv',date),'harbor-journal-task@a_1.service-2026-01-03.csv')
  assert.doesNotMatch(journalFileName('a/b\\c\r\n.service','txt',date),/[\\/\r\n]/)
  for (const format of ['txt','csv']) {
    const name = journalFileName(longest,format,date)
    assert.ok(Buffer.byteLength(name)<=255)
    assert.ok(name.startsWith('harbor-journal-xxx'))
    assert.ok(name.endsWith('.service-2026-01-03.'+format))
  }
})
