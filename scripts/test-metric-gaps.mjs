import assert from 'node:assert/strict'
import test from 'node:test'
import {metricGaps} from '../src/metricGaps.ts'
import {metricReport,metricsCsv} from '../src/metricsExport.ts'
import {serializeHistoryStats,summarizeHistory} from '../src/historyStats.ts'

test('empty history cannot establish an interval or coverage',()=>{
  assert.deepEqual(metricGaps([]),{
    pointCount:0,expectedCount:null,medianIntervalMs:null,gapCount:0,
    maxIntervalMs:null,coverage:null,longestRun:0,
  })
})

test('one timestamp, even if repeated, makes one run without a cadence',()=>{
  const single = metricGaps([0])
  assert.deepEqual(single,{
    pointCount:1,expectedCount:null,medianIntervalMs:null,gapCount:0,
    maxIntervalMs:null,coverage:null,longestRun:1,
  })
  assert.deepEqual(metricGaps([0,0,0]),single)
})

test('timestamps follow the history millisecond bounds without coercion',()=>{
  const limit = 8_640_000_000_000_000
  const invalid = [null,undefined,'42',false,{},new Date(0),NaN,Infinity,-Infinity,
    -1,0.1,limit+1,Number.MAX_SAFE_INTEGER+1]
  assert.deepEqual(metricGaps(invalid),metricGaps([]))
  assert.deepEqual(metricGaps([limit,...invalid,0]),{
    pointCount:2,expectedCount:2,medianIntervalMs:limit,gapCount:0,
    maxIntervalMs:limit,coverage:1,longestRun:2,
  })
})

test('numeric ordering and deduplication leave the original sequence untouched',()=>{
  const input = Object.freeze([100,10,20,0,20,110,100,10])
  assert.deepEqual(metricGaps(input),{
    pointCount:5,expectedCount:12,medianIntervalMs:10,gapCount:1,
    maxIntervalMs:80,coverage:5/12,longestRun:3,
  })
})

test('the median uses measured intervals, including sampling time after the timer',()=>{
  const start = 1_735_776_000_123
  const result = metricGaps([0,6200,12_200,18_300].map(offset=>start+offset))
  assert.deepEqual(result,{
    pointCount:4,expectedCount:4,medianIntervalMs:6100,gapCount:0,
    maxIntervalMs:6200,coverage:1,longestRun:4,
  })
})

test('an even interval count averages the two middle values without rounding',()=>{
  const result = metricGaps([0,12,13,41,50])
  assert.equal(result.medianIntervalMs,10.5)
  assert.equal(result.gapCount,1)
  assert.equal(result.longestRun,3)
  assert.equal(result.expectedCount,6)
})

test('exactly 2.5 times the median stays connected, one more millisecond splits',()=>{
  const at = metricGaps([0,6000,12_000,27_000])
  assert.equal(at.gapCount,0)
  assert.equal(at.maxIntervalMs,15_000)
  assert.equal(at.longestRun,4)
  assert.equal(at.coverage,4/6)
  const above = metricGaps([0,6000,12_000,27_001])
  assert.equal(above.gapCount,1)
  assert.equal(above.maxIntervalMs,15_001)
  assert.equal(above.longestRun,3)
})

test('each long interval counts once, even for consecutive gaps and an isolated point',()=>{
  assert.deepEqual(metricGaps([0,50,130,140,150,160,170]),{
    pointCount:7,expectedCount:18,medianIntervalMs:10,gapCount:2,
    maxIntervalMs:80,coverage:7/18,longestRun:5,
  })
})

test('the longest run can lie between two gaps in chronological order',()=>{
  const result = metricGaps([100,110,150,160,170,180,240,250])
  assert.equal(result.gapCount,2)
  assert.equal(result.longestRun,4)
  assert.equal(result.maxIntervalMs,60)
  assert.equal(result.coverage,8/16)
})

test('round the observed span once and include both endpoints',()=>{
  const result = metricGaps([100,110,120,134,148,158])
  assert.equal(result.medianIntervalMs,10)
  assert.equal(result.expectedCount,7)
  assert.equal(result.coverage,6/7)
  assert.equal(result.gapCount,0)
})

test('bursts cannot drive estimated coverage above 100 percent',()=>{
  const result = metricGaps([0,1,2,12,22,32])
  assert.equal(result.medianIntervalMs,10)
  assert.equal(result.expectedCount,6)
  assert.equal(result.coverage,1)
})

test('a sparse week keeps fractional coverage without enumerating missing samples',()=>{
  const week = 168*3_600_000
  const result = metricGaps([0,1,2,week])
  assert.equal(result.expectedCount,week+1)
  assert.equal(result.coverage,4/(week+1))
  assert.equal(result.gapCount,1)
  assert.equal(result.maxIntervalMs,week-2)
})

test('only merged loaded times affect quality and duplicate rows remain exportable',()=>{
  const trend = {start:0,end:3_600_000,count:900,series:[
    {points:[[100,5],[100,7],[160,9]],mean:31,peak:50},
    {points:[[110,25],[160,26]],mean:25,peak:26},
    {points:[[120,70],[160,72]],mean:71,peak:72},
  ]}
  const report = metricReport(trend)
  const {rows,reduced} = report
  assert.equal(reduced,true)
  assert.equal(report.stats[0].count,900)
  const csv = metricsCsv(rows)
  const json = ()=>serializeHistoryStats(summarizeHistory({rows,reduced,sampleCount:trend.count}),1,new Date(0))
  const before = json()
  assert.deepEqual(metricGaps(rows.map(row=>row.timestamp)),{
    pointCount:4,expectedCount:7,medianIntervalMs:10,gapCount:1,
    maxIntervalMs:40,coverage:4/7,longestRun:3,
  })
  assert.deepEqual(rows.map(row=>row.timestamp),[100,100,110,120,160])
  assert.equal(metricsCsv(rows),csv)
  assert.equal(json(),before)
  assert.equal(JSON.parse(before).sampleCount,900)
})
