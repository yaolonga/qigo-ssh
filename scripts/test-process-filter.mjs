import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { filterProcesses, processFilters } from '../src/processFilter.ts'
import { defaultSort, processList } from '../src/processList.ts'
import { sortProcesses } from '../src/processSort.ts'

// Resolve processExport's extensionless import just as in test-process-sort.mjs.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./processList'?'./processList.ts':id,ctx) }"
))
const {processCsv,processSummary} = await import('../src/processExport.ts')

function row(pid,stat,fields={}) {
  return Object.freeze({
    pid,ppid:987,user:'sample',cpu:1.5,memory:8,rssKib:4096,stat,elapsed:'01:20',name:'worker',...fields,
  })
}
const ids = rows=>rows.map(r=>r.pid)
const snapshot = Object.freeze([
  row(41,'Rl+',{name:'Tide  Job',cpu:125.4}),row(12,'S<s',{user:'TIDE'}),
  row(33,'D<NLsl+',{name:'资源同步'}),row(4,'Z'),row(51,'T+'),row(6,'tL'),
  row(7,'I<'),row(8,'X'),row(9,'x'),row(10,'K'),row(11,'W'),row(2,'P'),
  row(13,'Ssl',{name:'TIDE  Job',user:'示例'}),row(3,'R'),
])
const counts = {all:14,running:2,sleeping:2,uninterruptible:1,zombie:1,stopped:2,other:6}

for (const [group,expected] of Object.entries({
  running:[41,3],sleeping:[12,13],uninterruptible:[33],zombie:[4],stopped:[51,6],other:[7,8,9,10,11,2],
})) {
  test(processFilters[group]+'按 STAT 首字符分组，忽略修饰符，计数取完整快照',()=>{
    const result = filterProcesses(snapshot,'',group)
    assert.deepEqual(ids(result.matches),expected)
    assert.deepEqual(result.counts,counts)
  })
}

test('未知首字符、小写非状态码和空串归入其他，不从后续字符猜测状态',()=>{
  const unknown = ['?','?R','r','s','d','z',''].map((stat,i)=>row(i+1,stat))
  const {counts,matches} = filterProcesses([...unknown,row(8,'R')],'','other')
  assert.deepEqual(matches,unknown)
  assert.deepEqual(counts,{all:8,running:1,sleeping:0,uninterruptible:0,zombie:0,stopped:0,other:7})
  assert.match(processCsv(matches),/\?R 未知状态/)
})

test('状态和进程名、用户或 PID 取交集，保留原序和原行，忽略大小写和首尾空白',()=>{
  for (const [query,group,expected] of [
    ['  TiDe\t','sleeping',[12,13]],['tide','running',[41]],['  1 ','sleeping',[12,13]],
    ['示例','sleeping',[13]],['资源','uninterruptible',[33]],['  ','stopped',[51,6]],
    ['de  j','all',[41,13]],['de j','all',[]],['sample','zombie',[4]],
  ]) {
    const result = filterProcesses(snapshot,query,group)
    assert.deepEqual(result.counts,counts)
    assert.deepEqual(ids(result.matches),expected)
    for (const match of result.matches) assert.equal(match,snapshot.find(r=>r.pid===match.pid))
  }
})

test('全部状态兼容原搜索，保留字面匹配，不搜索状态、父 PID、用量或时长',()=>{
  const rows = [...snapshot,row(20,'S',{name:'task.*[2]'})]
  for (const query of ['','   ','TiDe','12','示例','同','.*[','worker sample','987','S<s','睡眠','01:20','125.4','4096']) {
    const {matches} = filterProcesses(rows,query,'all')
    assert.deepEqual(sortProcesses(matches,defaultSort),processList(rows,query,defaultSort),query)
  }
})

test('关键词、状态或交集均可零匹配，清除条件后恢复全部，换快照重算计数',()=>{
  const rows = [row(1,'R',{name:'queue'}),row(2,'Z')]
  const full = {all:2,running:1,sleeping:0,uninterruptible:0,zombie:1,stopped:0,other:0}
  for (const [query,group] of [['none','all'],['','sleeping'],['queue','zombie']]) {
    assert.deepEqual(filterProcesses(rows,query,group),{counts:full,matches:[]})
  }
  assert.deepEqual(filterProcesses(rows,'','all'),{counts:full,matches:rows})
  const updated = [row(1,'Z+',{name:'queue'})]
  assert.deepEqual(filterProcesses(updated,'queue','zombie'),{
    counts:{...full,all:1,running:0},matches:updated,
  })
})

test('空快照下所有选项计数均为零，无匹配、排名或 CSV 数据行',()=>{
  const empty = {all:0,running:0,sleeping:0,uninterruptible:0,zombie:0,stopped:0,other:0}
  assert.deepEqual(Object.keys(processFilters),Object.keys(empty))
  for (const group of Object.keys(processFilters)) {
    const {counts,matches} = filterProcesses([],'worker',group)
    assert.deepEqual(counts,empty)
    assert.deepEqual(matches,[])
    assert.deepEqual(processSummary(matches),{count:0,cpu:[],memory:[]})
    assert.equal(processCsv(matches),'PID,父 PID,用户,CPU%,内存%,RSS,状态,运行时长,进程名\r\n')
  }
})

test('两组前三名仅取交集，内存同值比较 RSS，四键双向排序和九列 CSV 共用全部匹配行',()=>{
  const rows = Object.freeze([
    row(2,'T',{name:'job 10',cpu:2,memory:3,rssKib:4097}),
    row(7,'t+',{name:'Job 2',cpu:9,memory:3}),row(5,'T',{name:'job 1',cpu:9,memory:1}),
    row(3,'t',{user:'job',cpu:1,memory:9}),
    row(4,'S',{name:'job',cpu:500,memory:50}),row(8,'T',{name:'hidden',cpu:600,memory:60}),
  ])
  const {counts,matches} = filterProcesses(rows,' JOB ','stopped')
  assert.equal(counts.stopped,5)
  const summary = processSummary(Object.freeze(matches))
  assert.equal(summary.count,4)
  assert.deepEqual(ids(summary.cpu),[5,7,2])
  assert.deepEqual(ids(summary.memory),[3,2,7])
  for (const [column,ascending,descending] of [
    ['cpu',[3,2,5,7],[5,7,2,3]],['memory',[5,7,2,3],[3,2,7,5]],
    ['pid',[2,3,5,7],[7,5,3,2]],['name',[5,7,2,3],[3,2,7,5]],
  ]) {
    for (const reverse of [false,true]) {
      const sorted = sortProcesses(matches,{column,descending:reverse})
      assert.deepEqual(ids(sorted),reverse ? descending : ascending)
      assert.deepEqual(processSummary(sorted),summary)
      const [header,...lines] = processCsv(sorted).trimEnd().split('\r\n')
      assert.equal(header,'PID,父 PID,用户,CPU%,内存%,RSS,状态,运行时长,进程名')
      assert.deepEqual(lines.map(line=>Number(line.split(',')[0])),ids(sorted))
      assert.ok(lines.includes('7,987,sample,9.0,3.0,4.0 MiB,t+ 跟踪暂停,01:20,Job 2'))
      assert.ok(lines.includes('5,987,sample,9.0,1.0,4.0 MiB,T 已暂停,01:20,job 1'))
    }
  }
})

test('2,048 行同名快照按行计数，四位数结果不截断且不改写输入',()=>{
  const rows = Object.freeze(Array.from({length:2048},(_,i)=>row(i+1,i%2 ? 'S' : 'Rl')))
  const {counts,matches} = filterProcesses(rows,'WORK','running')
  assert.deepEqual(counts,{all:2048,running:1024,sleeping:1024,uninterruptible:0,zombie:0,stopped:0,other:0})
  assert.deepEqual(ids(matches),Array.from({length:1024},(_,i)=>i*2+1))
  assert.deepEqual(ids(processSummary(matches).cpu),[1,3,5])
  assert.deepEqual(filterProcesses(rows,'','all').matches,rows)
})
