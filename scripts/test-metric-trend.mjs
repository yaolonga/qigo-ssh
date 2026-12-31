import assert from 'node:assert/strict'
import {register} from 'node:module'
import test from 'node:test'
import {serializeHistoryStats,summarizeHistory} from '../src/historyStats.ts'
import {metricGaps} from '../src/metricGaps.ts'
import {metricReport,metricsCsv} from '../src/metricsExport.ts'

// Node 22 needs explicit extensions for the two Vite imports.
register('data:text/javascript,'+encodeURIComponent(`
  export function resolve(id,ctx,next) {
    return next(['./historyStats','./metricGaps'].includes(id) ? id+'.ts' : id,ctx)
  }
`))
const {metricTrend} = await import('../src/metricTrend.ts')
const hour = 3_600_000
const lastTime = 8_640_000_000_000_000
const points = values=>values.map((cpu,i)=>({timestamp:i*hour,cpu}))
const analyze = rows=>metricTrend(rows)[0]
const near = (actual,expected)=>assert.ok(Number.isFinite(actual) &&
  Math.abs(actual-expected)<=1e-10*Math.max(1,Math.abs(expected)),actual+' ≠ '+expected)

test('空窗口没有统计值，三项均不能判断趋势',()=>{
  assert.deepEqual(metricTrend([]),['cpu','memory','disk'].map(metric=>({
    metric,count:0,segments:0,slopePerHour:null,direction:'insufficient',jumps:[],stats:null,
  })))
})

test('单点保留分布和峰值时刻，支持零值及时间与使用率上界',()=>{
  for (const [timestamp,cpu] of [[0,0],[lastTime,100],[321,37.12345]]) {
    assert.deepEqual(analyze([{timestamp,cpu}]),{
      metric:'cpu',count:1,segments:1,slopePerHour:null,direction:'insufficient',jumps:[],
      stats:{mean:cpu,peak:cpu,peakAt:timestamp,p50:cpu,p95:cpu},
    })
  }
})

test('同毫秒样本各计一次，不把零时间差当成突变或平稳',()=>{
  const rows = [{timestamp:0,cpu:10},{timestamp:0,cpu:50}]
  const oneTime = analyze(rows)
  assert.equal(oneTime.stats.mean,30)
  assert.equal(oneTime.slopePerHour,null)
  assert.deepEqual(oneTime.jumps,[])
  const more = analyze([...rows,{timestamp:hour,cpu:90}])
  near(more.slopePerHour,60)
  assert.deepEqual(more.jumps,[{timestamp:hour,from:50,to:90,delta:40}])
})

test('恒定小数序列斜率为零，峰值并列取最早',()=>{
  const result = analyze(points(Array(800).fill(33.333)))
  assert.equal(result.direction,'flat')
  assert.equal(result.slopePerHour,0)
  assert.equal(result.stats.peakAt,0)
  assert.equal(result.stats.p95,33.333)
  near(result.stats.mean,33.333)
  assert.deepEqual(result.jumps,[])
})

test('按数值排序，在相邻秩间插值，偶数和奇数窗口均保留原精度',()=>{
  const {stats} = analyze(points([100,2,80,0]))
  assert.equal(stats.mean,45.5)
  assert.equal(stats.p50,41)
  near(stats.p95,97)
  const odd = analyze(points([0.004,100,0,90.005,33.4567]))
  assert.equal(odd.stats.p50,33.4567)
  near(odd.stats.p95,98.001)
  near(odd.stats.mean,44.69314)
})

test('斜率分界为每小时正负 1 个百分点，原值判向',()=>{
  for (const [delta,direction] of [[1,'up'],[-1,'down'],[0.9999,'flat'],[-0.9999,'flat']]) {
    const result = analyze(points([50,50+delta]))
    near(result.slopePerHour,delta)
    assert.equal(result.direction,direction)
  }
})

test('回归累计与小数相减的浮点尾差不漏掉恰好达到分界的升降和突变',()=>{
  for (const sign of [1,-1]) {
    const result = analyze([0,3,4,8].map(t=>({timestamp:t*hour,cpu:40+sign*t})))
    near(result.slopePerHour,sign)
    assert.equal(result.direction,sign===1?'up':'down')
  }
  const {jumps} = analyze(points([44.02,64.02,44.02,64.019999]))
  assert.equal(jumps.length,2)
  near(jumps[0].delta,20)
  near(jumps[1].delta,-20)
})

test('不等间隔按真实时间最小二乘拟合，包含内部样本',()=>{
  const rows = [0,1,3].map((h,i)=>({timestamp:h*hour,cpu:i===0?20:40}))
  near(analyze(rows).slopePerHour,40/7)
  near(analyze(rows.map(row=>({...row,cpu:100-row.cpu}))).slopePerHour,-40/7)
})

test('接近日期上界时仍能分辨毫秒级变化',()=>{
  const rows = [0,1,2,4].map(ms=>({timestamp:lastTime-4+ms,cpu:100-ms*2}))
  const result = analyze(rows)
  assert.equal(result.direction,'down')
  near(result.slopePerHour,-2*hour)
})

test('突变含正负 20 边界，保留尖峰与回落，忽略略低于阈值的变化',()=>{
  const result = analyze(points([0,19.999,0,20,0,100,0]))
  assert.deepEqual(result.jumps,[
    {timestamp:3*hour,from:0,to:20,delta:20},
    {timestamp:4*hour,from:20,to:0,delta:-20},
    {timestamp:5*hour,from:0,to:100,delta:100},
    {timestamp:6*hour,from:100,to:0,delta:-100},
  ])
  assert.equal(result.stats.peakAt,5*hour)
  assert.equal(result.stats.p50,0)
  near(result.stats.p95,76)
})

test('严格超过中位间隔 2.5 倍才断段，缺口后孤点计入分布但不拉动斜率',()=>{
  const rows = [0,6000,12000,27000].map((timestamp,i)=>({timestamp,cpu:i===3?100:0}))
  const atLimit = analyze(rows)
  assert.equal(atLimit.segments,1)
  assert.equal(atLimit.direction,'up')
  assert.equal(atLimit.jumps.length,1)
  rows[3].timestamp++
  const gaps = metricGaps(rows.map(row=>row.timestamp))
  const result = analyze(rows)
  assert.equal(gaps.gapCount,1)
  assert.deepEqual(metricTrend(rows,gaps)[0],result)
  assert.equal(result.segments,2)
  assert.equal(result.slopePerHour,0)
  assert.equal(result.stats.mean,25)
  assert.equal(result.stats.peak,100)
  near(result.stats.p95,85)
  assert.deepEqual(result.jumps,[])
})

test('多段各自居中，按段内时间离差合并斜率，不跨缺口拟合',()=>{
  const rows = [0,1,2,12,13].map((h,i)=>({timestamp:h*hour,cpu:[10,14,18,90,88][i]}))
  const result = analyze(rows)
  assert.equal(result.segments,2)
  // The two runs contribute (xx,xy) = (2,8) and (0.5,-1) in hours.
  near(result.slopePerHour,2.8)
  assert.equal(result.stats.mean,44)
  assert.deepEqual(result.jumps,[])
})

test('非法时间中断所有列，缺失整行不抛异常',()=>{
  const valid = [{timestamp:0,cpu:1,memory:2,disk:3},{timestamp:hour,cpu:95,memory:96,disk:97}]
  const badTimes = [-1,0.5,lastTime+1,NaN,Infinity,'123',null,undefined,{},true,1n]
  for (const row of [null,undefined,...badTimes.map(timestamp=>({timestamp,cpu:80,memory:80,disk:80}))]) {
    for (const item of metricTrend([valid[0],row,valid[1]])) {
      assert.equal(item.count,2)
      assert.equal(item.segments,2)
      assert.equal(item.slopePerHour,null)
      assert.deepEqual(item.jumps,[])
    }
  }
})

test('缺项、越界和非数值只中断本列，其他列继续判定',()=>{
  for (const cpu of [undefined,null,NaN,-Infinity,Infinity,true,{},[99],'95',1n,-0.001,100.001]) {
    const [processor,memory,disk] = metricTrend([
      {timestamp:0,cpu:0,memory:80},{timestamp:hour,cpu,memory:40},{timestamp:2*hour,cpu:100,memory:0},
    ])
    assert.equal(processor.segments,2)
    assert.equal(processor.slopePerHour,null)
    assert.equal(processor.stats.mean,50)
    assert.deepEqual(processor.jumps,[])
    assert.equal(memory.direction,'down')
    assert.equal(memory.slopePerHour,-40)
    assert.equal(memory.jumps.length,2)
    assert.equal(disk.stats,null)
  }
})

test('时间倒退从新段开始，峰值并列仍取最早时间戳',()=>{
  const result = analyze([
    {timestamp:hour,cpu:100},{timestamp:2*hour,cpu:60},{timestamp:0,cpu:100},{timestamp:hour,cpu:100},
  ])
  assert.equal(result.stats.peakAt,0)
  assert.equal(result.segments,2)
  near(result.slopePerHour,-20)
  assert.deepEqual(result.jumps,[{timestamp:2*hour,from:100,to:60,delta:-40}])
})

test('使用当前窗口内含两端的合并行，独立缩减、实时明细与导出互不影响',()=>{
  const start = hour, end = 3*hour
  const series = [
    [[0,99],[start,10],[end,90],[end+1,100]],
    [[start,50],[2*hour,60],[end,70]],
    [[start,80],[2*hour,20],[end,0]],
  ].map(points=>({points,mean:33,peak:100,latest:points.at(-1)[1]}))
  const reading = {timestamp:end,cpu:90,memoryUsed:7,memoryTotal:10,diskUsed:0,diskTotal:10,
    load:[100,200,300],uptime:1000}
  const report = metricReport({start,end,count:120,series},reading)
  assert.equal(report.reduced,true)
  assert.equal(report.rows.at(-1).details.uptime,1000)
  assert.equal(report.stats[0].avg,50)
  assert.equal(report.stats[1].avg,33)
  const rows = Object.freeze(report.rows.map(row=>Object.freeze(row)))
  const summary = ()=>summarizeHistory({rows,sampleCount:120,reduced:true})
  const json = ()=>serializeHistoryStats(summary(),24,new Date(end))
  const before = [metricsCsv(rows),json()]
  const results = metricTrend(rows)
  assert.deepEqual(results.map(item=>item.count),[2,3,3])
  assert.deepEqual(results.map(item=>item.slopePerHour),[null,10,-40])
  assert.deepEqual(results.map(item=>item.jumps.length),[0,0,2])
  assert.deepEqual(results.map(item=>item.stats.mean),[50,60,100/3])
  for (const {metric,stats} of results) {
    const stat = summary().metrics[metric]
    assert.equal(Number(stats.mean.toFixed(2)),stat.avg)
    assert.equal(stats.peak,stat.max)
    assert.equal(stats.peakAt,stat.peakAt)
  }
  assert.deepEqual(results,metricTrend(metricReport({start,end,count:120,series}).rows))
  assert.deepEqual([metricsCsv(rows),json()],before)
})

test('三个窗口只反映本次查询，空历史不会继承前次分析',()=>{
  const end = 168*hour
  const series = [{points:[[0,100],[144*hour,60],[167*hour,10],[end,30]],peak:100,mean:50,latest:30}]
  for (const [hours,count,peak] of [[1,2,30],[24,3,60],[168,4,100],[1,2,30]]) {
    const {rows} = metricReport({start:end-hours*hour,end,count,series})
    const result = analyze(rows)
    assert.equal(result.count,count)
    assert.equal(result.stats.peak,peak)
  }
  assert.deepEqual(analyze(metricReport({start:0,end,count:0,series:null}).rows),analyze([]))
})

test('满额三条曲线各 800 点，缺项不会串列或凭空产生斜率和突变',()=>{
  const series = [0,1,2].map(offset=>({
    points:Array.from({length:800},(_,i)=>[i*3+offset,i%2?100:0]),peak:100,mean:50,latest:100,
  }))
  const {rows} = metricReport({start:0,end:2399,count:100_800,series})
  assert.equal(rows.length,2400)
  for (const item of metricTrend(rows)) {
    assert.equal(item.count,800)
    assert.equal(item.segments,800)
    assert.equal(item.slopePerHour,null)
    assert.equal(item.stats.mean,50)
    assert.equal(item.stats.p50,50)
    assert.equal(item.stats.p95,100)
    assert.deepEqual(item.jumps,[])
  }
})
