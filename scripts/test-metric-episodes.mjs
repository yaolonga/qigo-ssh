import assert from 'node:assert/strict'
import {register} from 'node:module'
import test from 'node:test'
import {serializeHistoryStats,summarizeHistory} from '../src/historyStats.ts'
import {metricGaps} from '../src/metricGaps.ts'
import {metricReport,metricsCsv} from '../src/metricsExport.ts'

// Resolve Vite's extensionless imports in Node 22.
register('data:text/javascript,'+encodeURIComponent(`
  export function resolve(id,ctx,next) {
    return next(['./api','./metricGaps','./thresholdSummary'].includes(id) ? id+'.ts' : id,ctx)
  }
`))
const {metricEpisodes} = await import('../src/metricEpisodes.ts')
const limit = (percent,enabled=true)=>({enabled,percent})
const cpuOnly = {cpu:limit(90),memory:limit(90,false),disk:limit(90,false)}
const all = {cpu:limit(90),memory:limit(80),disk:limit(70)}
const cpuRows = values=>values.map((cpu,i)=>({timestamp:i*5000,cpu}))
const analyze = rows=>metricEpisodes(rows,cpuOnly)[0]
const single = (time,peak)=>({start:time,end:time,peak,peakAt:time,sampleCount:1,durationMs:0})

test('空历史保留启用项，时长为零且无最长段',()=>{
  assert.deepEqual(analyze([]),{
    metric:'cpu',percent:90,validCount:0,episodes:[],totalDurationMs:0,longest:null,
  })
})

test('等于阈值不超限，零值有效，无有效读数与无超限可区分',()=>{
  const summary = analyze(cpuRows([0,89.999,90]))
  assert.deepEqual(summary,{...analyze([]),validCount:3})
  assert.deepEqual(analyze(cpuRows([NaN,undefined,101])),analyze([]))
})

test('单点也有最长段，严格按原值比较，不补一个采样周期',()=>{
  for (const values of [[90.001],[90.001,90],[90.001,0,70]]) {
    const summary = analyze(cpuRows(values))
    assert.deepEqual(summary.episodes,[single(0,90.001)])
    assert.deepEqual(summary.longest,single(0,90.001))
    assert.equal(summary.totalDurationMs,0)
  }
})

test('连续超限合并到末行，按实际毫秒差计算时长',()=>{
  const rows = [[0,90],[120,91],[250,99.9876],[411,93],[600,94]]
    .map(([timestamp,cpu])=>({timestamp,cpu}))
  const summary = analyze(rows)
  assert.deepEqual(summary.episodes,[
    {start:120,end:600,peak:99.9876,peakAt:250,sampleCount:4,durationMs:480},
  ])
  assert.equal(summary.totalDurationMs,480)
  assert.deepEqual(summary.longest,summary.episodes[0])
})

test('回落断段，累计只含超限首尾，最长按时长而非峰值或点数',()=>{
  const rows = [[0,100],[2,93],[4,91],[8,90],[12,92],[18,93],[22,20],[26,99]]
    .map(([timestamp,cpu])=>({timestamp,cpu}))
  const {episodes,totalDurationMs,longest} = analyze(rows)
  assert.deepEqual(episodes,[
    {start:0,end:4,peak:100,peakAt:0,sampleCount:3,durationMs:4},
    {start:12,end:18,peak:93,peakAt:18,sampleCount:2,durationMs:6},
    single(26,99),
  ])
  assert.equal(totalDurationMs,10)
  assert.deepEqual(longest,episodes[1])
})

test('峰值并列保留最早时刻，多个最长段并列保留首段',()=>{
  const {episodes,longest,totalDurationMs} = analyze(cpuRows([91,97,97,90,98,100,100]))
  assert.equal(totalDurationMs,20_000)
  assert.deepEqual(episodes.map(e=>e.peakAt),[5000,25_000])
  assert.deepEqual(longest,episodes[0])
})

test('无效使用率与缺项断开本项，其他指标仍可连续',()=>{
  const invalid = [-1,100.01,NaN,-Infinity,Infinity,'99',null,undefined,true,{},[99]]
  for (const cpu of invalid) {
    const middle = cpu===undefined ? {} : {cpu}
    const [processor,memory,disk] = metricEpisodes([
      {timestamp:0,cpu:91,memory:90},{timestamp:1,memory:91,...middle},{timestamp:2,cpu:98,memory:92},
    ],all)
    assert.deepEqual(processor.episodes,[single(0,91),single(2,98)])
    assert.equal(processor.validCount,2)
    assert.deepEqual(memory.episodes,[{start:0,end:2,peak:92,peakAt:2,sampleCount:3,durationMs:2}])
    assert.equal(disk.validCount,0)
  }
})

test('非法时间或缺失行中断所有项，Unix 毫秒两端都有效',()=>{
  const max = 8_640_000_000_000_000
  const row = timestamp=>({timestamp,cpu:91,memory:81,disk:71})
  const invalid = [-1,0.25,max+1,Infinity,NaN,'1',false,null,undefined]
  for (const middle of [...invalid.map(row),null,undefined,{}]) {
    for (const item of metricEpisodes([row(0),middle,row(max)],all)) {
      assert.deepEqual(item.episodes.map(e=>e.start),[0,max])
      assert.equal(item.totalDurationMs,0)
      assert.equal(item.validCount,2)
    }
  }
  assert.equal(analyze([row(0),row(max)]).totalDurationMs,max)
})

test('保留同毫秒的重复采样与中间回落，不按时间戳去重',()=>{
  const rows = [91,93,90,92,99].map(cpu=>({timestamp:123,cpu}))
  const {episodes,longest,validCount} = analyze(rows)
  assert.equal(validCount,5)
  assert.deepEqual(episodes,[{...single(123,93),sampleCount:2},{...single(123,99),sampleCount:2}])
  assert.deepEqual(longest,episodes[0])
})

test('倒退的时间切段，不产生负时长或重新排列原行',()=>{
  const rows = [10,20,0,10].map(timestamp=>({timestamp,cpu:100}))
  const {episodes,totalDurationMs} = analyze(rows)
  assert.deepEqual(episodes.map(e=>[e.start,e.end]),[[10,20],[0,10]])
  assert.equal(totalDurationMs,20)
  assert.deepEqual(rows.map(row=>row.timestamp),[10,20,0,10])
})

test('缺口沿用中位间隔的 2.5 倍边界，只在严格超过时断段',()=>{
  const times = [0,10,20,30,55,81]
  const rows = times.map(timestamp=>({timestamp,cpu:95}))
  const result = analyze(rows)
  assert.deepEqual(result,metricEpisodes(rows,cpuOnly,metricGaps(times))[0])
  assert.deepEqual(result.episodes.map(e=>[e.start,e.end,e.sampleCount]),[[0,55,5],[81,81,1]])
  assert.equal(result.totalDurationMs,55)
})

test('八种开关组合只分析启用项，禁用项连使用率也不读取',()=>{
  const metrics = ['cpu','memory','disk']
  for (let mask=0;mask<8;mask++) {
    const enabled = metrics.filter((_,i)=>mask & (1<<i))
    const settings = {extra:limit(1)}
    const row = {timestamp:0}
    for (const metric of metrics) {
      settings[metric] = limit(all[metric].percent,enabled.includes(metric))
      Object.defineProperty(row,metric,{get() {
        assert.ok(enabled.includes(metric))
        return all[metric].percent+1
      }})
    }
    const results = metricEpisodes([row],settings)
    assert.deepEqual(results.map(item=>item.metric),enabled)
    for (const item of results) assert.deepEqual(item.episodes,[single(0,item.percent+1)])
  }
})

test('开关须为布尔真，阈值须为 1 到 100 的整数',()=>{
  const rows = [{timestamp:0,cpu:100,memory:100,disk:100}]
  for (const percent of [0,-1,101,1.25,'90',NaN,Infinity,false,null,undefined]) {
    assert.deepEqual(metricEpisodes(rows,{cpu:limit(percent),memory:limit(50,1)}),[])
  }
  const [cpu,memory] = metricEpisodes(rows,{...cpuOnly,cpu:limit(1),memory:limit(100)})
  assert.deepEqual(cpu.episodes,[single(0,100)])
  assert.equal(memory.validCount,1)
  assert.equal(memory.longest,null)
})

test('三项使用各自阈值，重叠时段分别计时，不读取容量与实时读数',()=>{
  const rows = [
    {timestamp:0,cpu:92,memory:80,disk:71},
    {timestamp:5,cpu:91,memory:92,disk:71},
    {timestamp:10,cpu:90,memory:91,disk:72},
  ]
  for (const row of rows) Object.defineProperty(row,'details',{get(){assert.fail('读取了实时明细')}})
  const result = metricEpisodes(rows,all)
  assert.deepEqual(result.map(r=>[r.metric,r.totalDurationMs,r.longest.peakAt]),[
    ['cpu',5,0],['memory',5,5],['disk',10,10],
  ])
})

test('独立缩减的曲线按合并行分析，缺项不插值，CSV、汇总 JSON 和数据质量保持原样',()=>{
  const trend = {start:0,end:50,count:900,series:[
    {points:[[40,94],[10,91],[10,92],[30,93]],mean:40,peak:100},
    {points:[[10,90],[20,95],[30,93]],mean:92,peak:99},
    {points:[[10,70],[10,73],[40,71]],mean:56,peak:92},
  ]}
  const {rows,reduced} = metricReport(trend)
  assert.equal(reduced,true)
  assert.deepEqual(rows.map(r=>r.timestamp),[10,10,20,30,40])
  const json = ()=>serializeHistoryStats(summarizeHistory({rows,reduced,sampleCount:trend.count}),1,new Date(0))
  const quality = ()=>metricGaps(rows.map(r=>r.timestamp))
  const before = [metricsCsv(rows),json(),quality()]
  rows.forEach(Object.freeze)
  const [cpu,memory,disk] = metricEpisodes(Object.freeze(rows),all)
  assert.deepEqual(cpu.episodes.map(e=>[e.start,e.end,e.sampleCount]),[[10,10,2],[30,40,2]])
  assert.deepEqual(memory.episodes.map(e=>[e.start,e.end]),[[10,10],[20,30]])
  assert.deepEqual(disk.episodes,[single(10,73),single(40,71)])
  assert.deepEqual([metricsCsv(rows),json(),quality()],before)
})

test('同一快照可按新阈值重算，满 7 天样本上限仍保留末点和精确总时长',()=>{
  const count = 100_800
  const rows = Array.from({length:count},(_,i)=>({timestamp:i*6000,cpu:i===count-1?99:95}))
  const gaps = metricGaps(rows.map(r=>r.timestamp))
  const [first] = metricEpisodes(rows,cpuOnly,gaps)
  const [second] = metricEpisodes(rows,{...cpuOnly,cpu:limit(95)},gaps)
  const end = (count-1)*6000
  assert.deepEqual(second.episodes,[single(end,99)])
  assert.deepEqual(first.episodes,[{start:0,end,peak:99,peakAt:end,sampleCount:count,durationMs:end}])
  assert.equal(first.totalDurationMs,end)
})
