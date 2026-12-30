import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { filterProcesses, processFilters } from '../src/processFilter.ts'
import { sortProcesses } from '../src/processSort.ts'

// Match Vite's resolution for the two extensionless imports in these modules.
register('data:text/javascript,'+encodeURIComponent(`
  export function resolve(id,ctx,next) {
    return next(id==='./processList' || id==='./processSort' ? id+'.ts' : id,ctx)
  }
`))
const {processCsv,processSummary} = await import('../src/processExport.ts')
const {
  allProcessResources, filterProcessResources, processIssues, processLevel, summarizeProcessMetrics,
  summarizeProcessResources, validProcessRss,
} = await import('../src/processSummary.ts')

const row = (pid,fields={})=>Object.freeze({
  pid,ppid:1,user:'demo',name:'worker',cpu:0,memory:0,rssKib:0,stat:'S',elapsed:'00:01',...fields,
})
const ids = rows=>rows.map(item=>item.pid)
const select = (rows,filters)=>filterProcessResources(rows,{...allProcessResources,...filters})
const emptyLevels = {normal:0,high:0,veryHigh:0,unknown:0}

test('按原始用户逐进程合计，CPU 可超 100%，同名进程和零用量照常计数',()=>{
  const snapshot = Object.freeze([
    row(42,{user:'Ops',cpu:0.1,rssKib:1}),row(5,{user:'ops',cpu:30,rssKib:128}),
    row(8,{user:'Ops',cpu:140.2,rssKib:2048}),row(21,{user:'Ops',stat:'Z'}),
    row(1,{user:'1001',cpu:30}),row(10,{user:'1001'}),
  ])
  const summary = summarizeProcessResources(snapshot)
  assert.deepEqual(summary.users,[
    {user:'Ops',count:3,cpu:140.3,rssKib:2049n},
    {user:'1001',count:2,cpu:30,rssKib:0n},
    {user:'ops',count:1,cpu:30,rssKib:128n},
  ])
  assert.equal(summary.unknownRss,0)
  assert.deepEqual(ids(select(snapshot,{user:'Ops'})),[42,8,21])
  assert.deepEqual(ids(snapshot),[42,5,8,21,1,10])
})

test('精确用户名区分大小写、前缀、数字 UID、特殊键与全部选项',()=>{
  const users = ['ops','Ops','ops1','001','1','all','__proto__','constructor','测试']
  const rows = users.map((user,i)=>row(i+1,{user}))
  assert.deepEqual(summarizeProcessResources(rows).users.map(item=>item.user),users)
  for (const [i,user] of users.entries()) {
    assert.deepEqual(select(rows,{user}),[rows[i]])
  }
  assert.deepEqual(select(rows,{}),rows)
})

test('RSS 在累加前转为 BigInt，跨安全整数仍逐 KiB 精确',()=>{
  const limit = Number.MAX_SAFE_INTEGER
  const rows = [row(3,{rssKib:limit}),row(1,{rssKib:2}),row(2,{user:'x',rssKib:3})]
  const {users} = summarizeProcessResources(rows)
  assert.equal(users[0].rssKib,9007199254740993n)
  assert.equal(users[1].rssKib,3n)
})

for (const [metric,normal,high,veryHigh,unknown] of [
  ['cpu',[0,49.9],[50,99.9],[100,125.4,99_999_999.9],[100_000_000,-0.1]],
  ['memory',[0,9.9],[10,24.9],[25,99.9,100],[100.1,-0.1]],
]) {
  test(metric+' 逐档校验下界、上界、多核或满内存，档位互斥且覆盖全量',()=>{
    const groups = {normal,high,veryHigh,unknown}
    const rows = Object.values(groups).flat().map((value,i)=>row(i+1,{[metric]:value}))
    const summary = summarizeProcessResources(rows)[metric]
    for (const [level,values] of Object.entries(groups)) {
      for (const value of values) assert.equal(processLevel(metric,value),level)
      assert.equal(summary.levels[level],values.length)
      assert.deepEqual(select(rows,{[metric]:level}).map(item=>item[metric]),values)
    }
    assert.equal(Object.values(summary.levels).reduce((sum,n)=>sum+n,0),rows.length)
    assert.ok(summary.topShare>0 && summary.topShare<=100)
  })
}

test('非法百分比既不进合计也不进排名，另一项和进程数独立保留',()=>{
  const bad = [NaN,Infinity,-Infinity,-1,null,undefined,'50',false,100_000_000]
  const rows = bad.map((value,i)=>row(i+1,{cpu:value,memory:value,rssKib:1}))
  rows.push(row(20,{cpu:120,memory:Infinity}),row(21,{cpu:NaN,memory:40}))
  const {users,cpu,memory} = summarizeProcessResources(rows)
  assert.deepEqual(users,[{user:'demo',count:rows.length,cpu:120,rssKib:BigInt(bad.length)}])
  for (const [result,pid,value] of [[cpu,20,120],[memory,21,40]]) {
    assert.deepEqual(result.levels,{...emptyLevels,veryHigh:1,unknown:bad.length+1})
    assert.deepEqual(result.top,[{pid,name:'worker',value,share:100}])
    assert.equal(result.topShare,100)
  }
  assert.equal(select(rows,{cpu:'unknown',memory:'unknown'}).length,bad.length)
})

test('无效 RSS 不参与用户合计，内存百分比仍可排名且有效 RSS 优先',()=>{
  const bad = [NaN,Infinity,-1,0.5,2**53,'4096',null,undefined]
  for (const value of bad) assert.equal(validProcessRss(value),false)
  for (const value of [0,1,Number.MAX_SAFE_INTEGER]) assert.equal(validProcessRss(value),true)
  const rows = bad.map((rssKib,i)=>row(i+1,{rssKib,memory:10,cpu:0.1}))
  rows.push(row(20,{rssKib:0,memory:10}),row(21,{rssKib:7,memory:10}))
  const {users,memory,unknownRss} = summarizeProcessResources(rows)
  assert.equal(unknownRss,bad.length)
  assert.deepEqual(users,[{user:'demo',count:rows.length,cpu:0.8,rssKib:7n}])
  assert.deepEqual(ids(memory.top),[21,20,1])
  assert.equal(memory.topShare,30)
})

test('Z、T/t、D 只按 STAT 首字符计数，状态与搜索均不缩小异常统计',()=>{
  const rows = ['Z+','Z','T','tL','T+','D<','S','R','I','X','x','K','W','P','?Z','','z'].map((stat,i)=>row(i+1,{stat}))
  for (const filter of Object.keys(processFilters)) {
    const {counts,matches} = filterProcesses(rows,'no match',filter)
    assert.deepEqual(matches,[])
    assert.deepEqual(processIssues(counts),{zombie:2,stopped:3,uninterruptible:1,all:6})
  }
})

test('Top 占各自完整百分比之和，内存并列按 RSS 再按 PID，进程名不去重',()=>{
  const rows = Object.freeze([
    row(31,{cpu:50,memory:30,rssKib:8}),row(7,{cpu:100,memory:30,rssKib:8}),
    row(18,{cpu:200,memory:30,rssKib:7}),row(42,{cpu:50,memory:60,rssKib:5}),
  ])
  for (const snapshot of [rows,rows.toReversed()]) {
    const {cpu,memory} = summarizeProcessResources(snapshot)
    assert.deepEqual(ids(cpu.top),[18,7,31])
    assert.deepEqual(cpu.top.map(item=>item.share),[50,25,12.5])
    assert.equal(cpu.topShare,87.5)
    assert.deepEqual(ids(memory.top),[42,7,31])
    assert.deepEqual(memory.top.map(item=>item.share),[40,20,20])
    assert.equal(memory.topShare,80)
  }
})

test('占比保留一位小数，恰好半档向上舍入，合计独立计算',()=>{
  const rows = Array.from({length:16},(_,i)=>row(i+1,{cpu:0.1,memory:0.1}))
  const {cpu,memory} = summarizeProcessResources(rows)
  for (const result of [cpu,memory]) {
    assert.deepEqual(result.top.map(item=>item.share),[6.3,6.3,6.3])
    assert.equal(result.topShare,18.8)
  }
  assert.equal(summarizeProcessResources(rows.slice(0,3)).cpu.topShare,100)
})

test('零分母、单行、全部无效各自返回有限占比，有效零值保留名次',()=>{
  const summary = summarizeProcessResources([row(11,{memory:NaN})])
  assert.deepEqual(summary.cpu.top,[{pid:11,name:'worker',value:0,share:0}])
  assert.equal(summary.cpu.topShare,0)
  assert.deepEqual(summary.memory,{levels:{...emptyLevels,unknown:1},top:[],topShare:0})
  assert.equal(summarizeProcessResources([row(1,{cpu:201})]).cpu.topShare,100)
})

test('空快照无用户、档位、异常、占比或匹配行，CSV 仅有原表头',()=>{
  const metric = {levels:emptyLevels,top:[],topShare:0}
  assert.deepEqual(summarizeProcessResources([]),{users:[],unknownRss:0,cpu:metric,memory:metric})
  const {matches,counts} = filterProcesses([],'job','stopped')
  assert.deepEqual(processIssues(counts),{all:0,stopped:0,zombie:0,uninterruptible:0})
  assert.deepEqual(select(matches,{user:'gone',cpu:'high'}),[])
  assert.equal(processCsv(matches),'PID,父 PID,用户,CPU%,内存%,RSS,状态,运行时长,进程名\r\n')
})

const job = (pid,fields)=>row(pid,{user:'team',name:'job '+pid,stat:'T+',cpu:60,memory:10,rssKib:1024,...fields})
const snapshot = Object.freeze([
  job(10,{cpu:80,rssKib:1025}),job(3,{stat:'t',cpu:80}),job(2,{cpu:50,memory:20}),
  job(7,{name:'JOB 1',cpu:70,memory:15}),job(4,{name:'hidden'}),job(5,{user:'Team'}),
  job(6,{stat:'Z'}),job(8,{cpu:500}),job(9,{memory:25}),job(1,{cpu:1,memory:1}),
])
const selection = {user:'team',cpu:'high',memory:'high'}

test('关键词、状态、精确用户、CPU 和内存须在同一进程上命中，筛选保留行引用及原序',()=>{
  const {matches,counts} = filterProcesses(snapshot,'  JoB  ','stopped')
  const filtered = filterProcessResources(Object.freeze(matches),selection)
  assert.deepEqual(ids(filtered),[10,3,2,7])
  filtered.forEach((item,i)=>assert.equal(item,snapshot[i]))
  assert.deepEqual(processIssues(counts),{all:10,zombie:1,stopped:9,uninterruptible:0})
  assert.deepEqual(ids(filterProcessResources(filterProcesses(snapshot,'TEAM','stopped').matches,selection)),[10,3,2,7,4])
  assert.deepEqual(ids(filterProcessResources(filterProcesses(snapshot,'10','stopped').matches,selection)),[10])
  assert.deepEqual(select(matches,{...selection,cpu:'veryHigh',memory:'veryHigh'}),[])
})

test('四键双向排序与九列 CSV 共用所有匹配行，匹配前三名和快照占比独立',()=>{
  const full = summarizeProcessResources(snapshot)
  assert.deepEqual(ids(full.cpu.top),[8,3,10])
  assert.deepEqual(ids(full.memory.top),[9,2,7])
  const filtered = filterProcessResources(filterProcesses(snapshot,'job','stopped').matches,selection)
  const leaders = summarizeProcessMetrics(filtered)
  assert.deepEqual(ids(leaders.cpu.top),[3,10,7])
  assert.deepEqual(ids(leaders.memory.top),[2,7,10])
  const previous = processSummary(filtered)
  for (const metric of ['cpu','memory']) {
    const displayed = leaders[metric].top.map(({pid,name,value})=>({pid,name,value:value.toFixed(1)+'%'}))
    assert.deepEqual(displayed,previous[metric])
  }
  for (const [column,ascending,descending] of [
    ['cpu',[2,7,3,10],[3,10,7,2]],['memory',[3,10,7,2],[2,7,10,3]],
    ['pid',[2,3,7,10],[10,7,3,2]],['name',[7,2,3,10],[10,3,2,7]],
  ]) {
    for (const reverse of [false,true]) {
      const sorted = sortProcesses(filtered,{column,descending:reverse})
      assert.deepEqual(ids(sorted),reverse ? descending : ascending)
      assert.deepEqual(summarizeProcessMetrics(sorted),leaders)
      const [header,...lines] = processCsv(sorted).trimEnd().split('\r\n')
      assert.equal(header,'PID,父 PID,用户,CPU%,内存%,RSS,状态,运行时长,进程名')
      assert.deepEqual(lines.map(line=>Number(line.split(',')[0])),ids(sorted))
      assert.ok(lines.includes('3,1,team,80.0,10.0,1.0 MiB,t 跟踪暂停,00:01,job 3'))
    }
  }
  assert.deepEqual(summarizeProcessResources(snapshot),full)
})

test('未知档位仍可筛选，缺失值不进入匹配排名，有效字段继续计入',()=>{
  const rows = [job(1,{cpu:null}),job(2,{memory:undefined}),job(3,{cpu:Infinity,memory:-1}),job(4)]
  const filtered = select(rows,{cpu:'unknown'})
  assert.deepEqual(ids(filtered),[1,3])
  const leaders = summarizeProcessMetrics(filtered)
  assert.deepEqual(leaders.cpu.top,[])
  assert.deepEqual(leaders.memory.top,[{pid:1,name:'job 1',value:10,share:100}])
  assert.deepEqual(ids(summarizeProcessMetrics(rows).cpu.top),[2,4])
})

test('旧用户在刷新后消失时保留零匹配，清空筛选可恢复，重现后再次命中',()=>{
  const refreshed = [job(1,{user:'another'}),job(2,{user:'Team'})]
  assert.deepEqual(filterProcessResources(refreshed,selection),[])
  assert.deepEqual(summarizeProcessResources(refreshed).users.map(item=>item.user),['another','Team'])
  assert.deepEqual(filterProcessResources(refreshed,allProcessResources),refreshed)
  assert.deepEqual(ids(filterProcessResources([...refreshed,job(3)],selection)),[3])
})

test('2,048 行上限下用户合计、分级和 CSV 不截断，最长用户名与进程名完整保留',()=>{
  const user = 'u'.repeat(64), name = '文'.repeat(85)
  const rows = Object.freeze(Array.from({length:2048},(_,i)=>row(i+1,{
    user,name,stat:i%2?'R':'D',cpu:99_999_999.9,memory:100,rssKib:Number.MAX_SAFE_INTEGER,
  })))
  const full = summarizeProcessResources(rows)
  assert.deepEqual(full.users,[{user,count:2048,cpu:204_799_999_795.2,rssKib:2048n*BigInt(Number.MAX_SAFE_INTEGER)}])
  assert.equal(full.cpu.levels.veryHigh,2048)
  assert.equal(full.memory.levels.veryHigh,2048)
  assert.equal(full.cpu.topShare,0.1)
  assert.equal(full.cpu.top[0].name,name)
  const {counts,matches} = filterProcesses(rows,'文','uninterruptible')
  assert.equal(processIssues(counts).all,1024)
  const filtered = select(matches,{user,cpu:'veryHigh',memory:'veryHigh'})
  const sorted = sortProcesses(filtered,{column:'pid',descending:true})
  const lines = processCsv(sorted).trimEnd().split('\r\n').slice(1)
  assert.deepEqual(lines.map(line=>Number(line.split(',')[0])),Array.from({length:1024},(_,i)=>2047-i*2))
  assert.ok(lines.every(line=>line.includes(user) && line.endsWith(','+name)))
})
