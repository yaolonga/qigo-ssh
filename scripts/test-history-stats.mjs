import assert from 'node:assert/strict'
import test from 'node:test'
import {historyStatsFileName,serializeHistoryStats,summarizeHistory} from '../src/historyStats.ts'

const now = new Date('2026-12-30T02:03:04.567Z')
const row = (timestamp,cpu,memory,disk) => ({timestamp,cpu,memory,disk})
const summary = (rows,sampleCount=rows.length,reduced=false) =>
  summarizeHistory({rows,sampleCount,reduced})

test('empty data has three unavailable metrics and cannot be exported',()=>{
  const result = summary([],0)
  assert.deepEqual(result,{
    sampleCount:0,pointCount:0,reduced:false,hasData:false,
    metrics:{cpu:null,memory:null,disk:null},
  })
  assert.throws(()=>serializeHistoryStats(result,1,now),/没有可导出的指标历史/)
})

test('a single point supplies all values and its timestamp as the peak time',()=>{
  const result = summary([row(1_735_776_000_123,12.345,25,0)],4)
  assert.deepEqual(result.metrics,{
    cpu:{count:1,min:12.35,max:12.35,avg:12.35,peakAt:1_735_776_000_123},
    memory:{count:1,min:25,max:25,avg:25,peakAt:1_735_776_000_123},
    disk:{count:1,min:0,max:0,avg:0,peakAt:1_735_776_000_123},
  })
  assert.equal(result.sampleCount,4)
})

test('equal peaks choose the earliest timestamp even when loaded points are unsorted',()=>{
  const result = summary([row(300,80),row(100,80),row(200,90),row(50,90),row(400,70)])
  assert.equal(result.metrics.cpu.peakAt,50)
  assert.equal(result.metrics.cpu.max,90)
})

test('averages are arithmetic and rounded with the existing two-decimal display rule',()=>{
  const result = summary([row(1,1),row(2,2),row(3,2)])
  assert.equal(result.metrics.cpu.avg,1.67)
  assert.equal(summary([row(1,1.125)]).metrics.cpu.avg,1.13)
  assert.equal(summary([row(1,1.005)]).metrics.cpu.avg,1)
})

test('NaN, infinity, negative and over-100 usage values are ignored per metric',()=>{
  const result = summary([
    row(1,NaN,-1,101),
    row(2,Infinity,50,100),
    row(3,-0.01,NaN,0),
    row(4,0,0,50),
    row(5,100,100,75),
    row(6,'42',undefined,null),
  ],6)
  assert.deepEqual(result.metrics.cpu,{count:2,min:0,max:100,avg:50,peakAt:5})
  assert.deepEqual(result.metrics.memory,{count:3,min:0,max:100,avg:50,peakAt:5})
  assert.deepEqual(result.metrics.disk,{count:4,min:0,max:100,avg:56.25,peakAt:2})
})

test('invalid timestamps do not create data and reduced state is retained for labeling',()=>{
  const result = summary([
    row(-1,10),row(1.5,20),row(Number.MAX_SAFE_INTEGER+1,30),row(0,40),
  ],100,true)
  assert.equal(result.reduced,true)
  assert.equal(result.pointCount,1)
  assert.deepEqual(result.metrics.cpu,{count:1,min:40,max:40,avg:40,peakAt:0})
})

test('partial metrics remain explicit and JSON contains only the versioned whitelist',()=>{
  const result = summary([row(1,10,20),row(2,20,undefined,30)],2)
  const data = JSON.parse(serializeHistoryStats(result,24,now))
  assert.deepEqual(Object.keys(data).sort(),['exportedAt','format','hours','metrics','sampleCount','version'])
  assert.deepEqual(Object.keys(data.metrics).sort(),['cpu','disk','memory'])
  for (const metric of ['cpu','memory','disk']) {
    assert.deepEqual(Object.keys(data.metrics[metric]).sort(),['avg','max','min','peakAt'])
  }
  assert.deepEqual(data,{
    format:'harbor-metric-history-summary',version:1,exportedAt:'2026-12-30T02:03:04.567Z',
    hours:24,sampleCount:2,
    metrics:{
      cpu:{min:10,max:20,avg:15,peakAt:'1970-01-01T00:00:00.002Z'},
      memory:{min:20,max:20,avg:20,peakAt:'1970-01-01T00:00:00.001Z'},
      disk:{min:30,max:30,avg:30,peakAt:'1970-01-01T00:00:00.002Z'},
    },
  })
  assert.ok(!JSON.stringify(data).includes('connection'))
  assert.ok(!JSON.stringify(data).includes('host'))
  assert.ok(!JSON.stringify(data).includes('timestamp'))
})

test('missing metric values serialize as null while another valid metric keeps export enabled',()=>{
  const data = JSON.parse(serializeHistoryStats(summary([row(1,10)]),1,now))
  assert.deepEqual(data.metrics.cpu,{min:10,max:10,avg:10,peakAt:'1970-01-01T00:00:00.001Z'})
  assert.deepEqual(data.metrics.memory,{min:null,max:null,avg:null,peakAt:null})
  assert.deepEqual(data.metrics.disk,{min:null,max:null,avg:null,peakAt:null})
})

test('file name contains the selected period and local calendar date',()=>{
  const previous = process.env.TZ
  try {
    process.env.TZ = 'America/New_York'
    assert.equal(historyStatsFileName(1,new Date('2027-01-01T02:00:00Z')),
      'harbor-metric-history-summary-1h-2026-12-31.json')
    assert.equal(historyStatsFileName(168,new Date('2027-02-04T15:00:00Z')),
      'harbor-metric-history-summary-168h-2027-02-04.json')
  } finally {
    if (previous===undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
})
