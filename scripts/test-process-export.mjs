import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { processList } from '../src/processList.ts'

// Vite resolves extensionless imports. Node 22 needs the .ts suffix for this dependency.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./processList'?'./processList.ts':id,ctx) }"
))
const {processCsv,processFileName,processSummary} = await import('../src/processExport.ts')

process.env.TZ = 'America/New_York'
const header = 'PID,父 PID,用户,CPU%,内存%,RSS,状态,运行时长,进程名\r\n'
const base = {
  pid:12,ppid:0,user:'示例',cpu:123.4,memory:5,rssKib:1536,stat:'Rl+',elapsed:'2-01:23:45',name:'demo  worker',
}
const ids = entries=>entries.map(entry=>entry.pid)

test('CSV 仅输出面板九列，保留状态说明、时长和名称内空格',()=>{
  const row = Object.freeze({...base,extra:'hidden',sessionId:'fake-session'})
  assert.equal(processCsv([row]),header+'12,0,示例,123.4,5.0,1.5 MiB,Rl+ 运行或就绪,2-01:23:45,demo  worker\r\n')
})

test('CSV 对逗号、双引号、CR、LF 和多行字段转义，保留中文与内部符号',()=>{
  const row = {...base,user:'"甲",乙',name:'甲\r乙\n丙\r\n"丁",戊=a+b-c@d'}
  assert.equal(processCsv([row]),header+
    '12,0,"""甲"",乙",123.4,5.0,1.5 MiB,Rl+ 运行或就绪,2-01:23:45,"甲\r乙\n丙\r\n""丁"",戊=a+b-c@d"\r\n')
})

test('CSV 先防公式再转义，覆盖前导空白、不可见字符和全角前缀',()=>{
  for (const prefix of ['=','+','-','@','  \t=','\uFEFF+','\u200B-','\u3000@','＝','＋','－','＠']) {
    const text = prefix+'demo'
    const row = Object.freeze({...base,user:text,name:text+', "甲"'})
    assert.equal(processCsv([row]),header+
      `12,0,'${text},123.4,5.0,1.5 MiB,Rl+ 运行或就绪,2-01:23:45,"'${text}, ""甲"""\r\n`)
  }
})

test('CSV 保护开头的制表符和换行符，状态与时长也按单元格处理',()=>{
  const row = {...base,user:'\t用户',stat:'=x',elapsed:'+y',name:'\r\n@z'}
  assert.equal(processCsv([row]),header+"12,0,'\t用户,123.4,5.0,1.5 MiB,'=x 未知状态,'+y,\"'\r\n@z\"\r\n")
})

test('筛选和表格排序决定导出范围与顺序，榜单只对命中项独立排名',()=>{
  const rows = [
    {...base,pid:9,name:'skip',cpu:999,memory:100},
    {...base,pid:3,name:'Demo A',cpu:30,memory:20},
    {...base,pid:40,name:'Demo B',cpu:1,memory:40},
    {...base,pid:5,name:'Demo C',cpu:90,memory:10},
    {...base,pid:11,name:'Demo D',cpu:3,memory:30},
  ]
  const matches = Object.freeze(processList(rows,' dEmO ',{column:'pid',descending:true}))
  const summary = processSummary(matches)
  assert.equal(summary.count,4)
  assert.deepEqual(ids(summary.cpu),[5,3,11])
  assert.deepEqual(ids(summary.memory),[40,11,3])
  assert.deepEqual(ids(matches),[40,11,5,3])
  const csv = processCsv(matches)
  assert.deepEqual(csv.trimEnd().split('\r\n').slice(1).map(line=>Number(line.split(',')[0])),[40,11,5,3])
  assert.ok(!csv.includes('skip'))
})

test('同名不同 PID 分别排名，CPU 并列按 PID，内存并列先按 RSS 再按 PID',()=>{
  const rows = [20,11,3,8].map(pid=>Object.freeze({...base,pid,rssKib:pid===20?2048:1024}))
  for (const order of [rows,rows.toReversed()]) {
    const {cpu,memory,count} = processSummary(Object.freeze(order))
    assert.equal(count,4)
    assert.deepEqual(ids(cpu),[3,8,11])
    assert.deepEqual(ids(memory),[20,3,8])
  }
})

test('不足三项时按实际条数列出名称和百分比，零值也保留',()=>{
  const zero = {...base,pid:1,name:'空闲',cpu:0,memory:0}
  const idle = {pid:1,name:'空闲',value:'0.0%'}
  assert.deepEqual(processSummary([zero]),{count:1,cpu:[idle],memory:[idle]})
  assert.deepEqual(processSummary([zero,base]),{
    count:2,
    cpu:[{pid:12,name:'demo  worker',value:'123.4%'},idle],
    memory:[{pid:12,name:'demo  worker',value:'5.0%'},idle],
  })
})

test('空快照与零匹配均无榜单，CSV 仅有表头',()=>{
  for (const rows of [[],processList([base],'missing',{column:'cpu',descending:true})]) {
    assert.deepEqual(processSummary(rows),{count:0,cpu:[],memory:[]})
    assert.equal(processCsv(rows),header)
  }
})

test('百分比保留一位小数，支持多核 CPU 和内存上限，RSS 区分零值与 0.1 MiB 边界',()=>{
  for (const [rssKib,rss] of [[0,'0 MiB'],[1,'<0.1 MiB'],[102,'<0.1 MiB'],[103,'0.1 MiB'],
    [1024,'1.0 MiB'],[Number.MAX_SAFE_INTEGER,'8796093022208.0 MiB']]) {
    const csv = processCsv([{...base,cpu:0,memory:0,rssKib}])
    assert.equal(csv,header+'12,0,示例,0.0,0.0,'+rss+',Rl+ 运行或就绪,2-01:23:45,demo  worker\r\n')
  }
  const rows = [{...base,cpu:99999999.9,memory:100}]
  assert.ok(processCsv(rows).includes(',99999999.9,100.0,'))
  const summary = processSummary(rows)
  assert.equal(summary.cpu[0].value,'99999999.9%')
  assert.equal(summary.memory[0].value,'100.0%')
})

test('2048 行完整导出，保留最长中文进程名和用户名，汇总只截取各前三项',()=>{
  const rows = Array.from({length:2048},(_,i)=>({...base,pid:i+1,cpu:i/10}))
  rows[2047] = {...rows[2047],user:'u'.repeat(64),name:'文'.repeat(85)}
  const lines = processCsv(rows).split('\r\n')
  assert.equal(lines.length,2050)
  assert.equal(lines[2049],'')
  assert.ok(lines[2048].startsWith('2048,0,'+'u'.repeat(64)+',204.7,'))
  assert.ok(lines[2048].endsWith(','+'文'.repeat(85)))
  const {count,cpu,memory} = processSummary(rows)
  assert.equal(count,2048)
  assert.deepEqual(ids(cpu),[2048,2047,2046])
  assert.deepEqual(ids(memory),[1,2,3])
})

test('文件名只含固定前缀、本机日历日期和扩展名，月日补零，跨年不误用 UTC',()=>{
  assert.equal(processFileName(new Date(2026,0,3,0,1)),'harbor-processes-2026-01-03.csv')
  assert.equal(processFileName(new Date('2027-01-01T04:59:00Z')),'harbor-processes-2026-12-31.csv')
  assert.equal(processFileName(new Date('2027-01-01T05:00:00Z')),'harbor-processes-2027-01-01.csv')
})
