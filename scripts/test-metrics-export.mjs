import test from 'node:test'
import assert from 'node:assert/strict'
import {csvCell, formatStatistic, metricReport, metricsCsv} from '../src/metricsExport.ts'

const hour = 3_600_000
const end = Date.parse('2025-01-02T00:00:00.123Z')
const header = 'timestamp_iso,cpu_percent,memory_percent,disk_percent,load_1m,load_5m,load_15m,'+
  'uptime_seconds,memory_used_bytes,memory_total_bytes,disk_used_bytes,disk_total_bytes'
const reading = {
  timestamp:end,cpu:12.34567,memoryUsed:2,memoryTotal:8,diskUsed:0,diskTotal:40,
  load:[0,0.25,1.5],uptime:0,historyError:null,
}
const series = points=>({points,latest:points.at(-1)?.[1]})
const single = {
  start:end-hour,end,count:1,
  series:[series([[end,reading.cpu]]),series([[end,25]]),series([[end,0]])],
}
const stat = (report,header)=>report.stats.find(s=>s.header===header)
const csvRows = report=>metricsCsv(report.rows).split('\r\n').slice(1,-1).map(line=>line.split(','))

test('empty, missing and unusable series never export a live reading on its own',()=>{
  for (const trend of [
    {...single,count:0,series:null}, {...single,count:0}, {...single,series:[]},
    {...single,series:[series([])]}, {...single,series:[series([[end,NaN]])]},
  ]) {
    const report = metricReport(trend,reading)
    assert.deepEqual(report.rows,[])
    assert.equal(report.start,undefined)
    assert.equal(report.end,undefined)
    assert.deepEqual(report.stats,[])
    assert.equal(metricsCsv(report.rows),header+'\r\n')
  }
})

test('one matched sample keeps fractional CPU, UTC milliseconds, zero readings and all units',()=>{
  const report = metricReport(single,reading)
  assert.equal(report.start,end)
  assert.equal(report.end,end)
  assert.equal(report.reduced,false)
  assert.equal(metricsCsv(report.rows),header+'\r\n2025-01-02T00:00:00.123Z,12.34567,25,0,0,0.25,1.5,0,2,8,0,40\r\n')
  assert.equal(report.stats.length,11)
  for (const [i,value] of [12.34567,25,0,0,0.25,1.5,0,2,8,0,40].entries()) {
    const {min,avg,max,count} = report.stats[i]
    assert.deepEqual([min,avg,max,count],[value,value,value,1])
  }
})

test('offline history leaves load, uptime and bytes blank and ignores extra profile metadata',()=>{
  const report = metricReport({...single,name:'Example',id:'fake',extra:'not a metric'})
  assert.deepEqual(csvRows(report),[['2025-01-02T00:00:00.123Z','12.34567','25','0','','','','','','','','']])
  assert.equal(stat(report,'load_1m'),undefined)
  assert.equal(stat(report,'uptime_seconds'),undefined)
})

test('independently reduced series join on timestamp, sort chronologically and preserve inputs',()=>{
  const trend = {start:0,end:100,count:4,series:[
    series([[90,1],[10,0],[40,2]]),series([[10,20],[20,30],[90,40]]),series([[10,70],[90,80]]),
  ]}
  const before = structuredClone(trend)
  const report = metricReport(trend)
  assert.deepEqual([report.start,report.end],[10,90])
  assert.deepEqual(csvRows(report).map(row=>row.slice(0,4)),[
    ['1970-01-01T00:00:00.010Z','0','20','70'],
    ['1970-01-01T00:00:00.020Z','','30',''],
    ['1970-01-01T00:00:00.040Z','2','',''],
    ['1970-01-01T00:00:00.090Z','1','40','80'],
  ])
  assert.deepEqual(trend,before)
})

test('same-millisecond samples keep occurrence order without copying one live reading to both',()=>{
  const trend = {...single,count:2,series:[series([[end,reading.cpu],[end,80]]),single.series[1],single.series[2]]}
  const rows = csvRows(metricReport(trend,reading))
  assert.deepEqual(rows.map(row=>row.slice(1,5)),[['12.34567','25','0',''],['80','','','']])
})

for (const hours of [1,24,168]) {
  test(hours+'h query includes both endpoints and excludes one millisecond beyond either end',()=>{
    const start = end-hours*hour
    const points = [[start-1,99],[start,5],[start+1,2],[end,8],[end+1,100]]
    const report = metricReport({start,end,count:5,series:[{points,mean:42.8,peak:100}]})
    assert.deepEqual(report.rows.map(r=>r.timestamp),[start,start+1,end])
    assert.deepEqual([report.start,report.end],[start,end])
    const {count,min,avg,max} = stat(report,'cpu_percent')
    assert.deepEqual([count,min,avg,max],[3,2,5,8])
  })
}

test('zero timestamp is valid, invalid dates and non-finite data do not create samples',()=>{
  const points = [[-1,1],[0,0],[1.2,4],[NaN,3],[Infinity,4],[8_640_000_000_000_001,5],
    [1,NaN],[2,Infinity],[3,null],[4,undefined],[5,'42']]
  const report = metricReport({start:0,end:Number.MAX_SAFE_INTEGER,count:points.length,series:[series(points)]})
  assert.deepEqual([report.start,report.end],[0,0])
  assert.deepEqual(csvRows(report).map(row=>row.slice(0,2)),[['1970-01-01T00:00:00.000Z','0']])
  assert.equal(metricReport({...single,start:end+1}).rows.length,0)
})

test('min, arithmetic mean and max use the valid values of each metric independently',()=>{
  const report = metricReport({start:0,end:200,count:4,series:[
    series([[0,7.25],[1,9.5],[199,2],[200,0.125]]),
    series([[0,0],[1,null],[199,5],[200,NaN]]),series([]),
  ]})
  const values = report.stats.map(({count,min,avg,max})=>[count,min,avg,max])
  assert.deepEqual(values,[[4,0.125,4.71875,9.5],[2,0,2.5,5]])
})

test('full-series count, mean and peak survive downsampling while the minimum comes from retained extrema',()=>{
  const report = metricReport({start:0,end:100,count:900,series:[
    {points:[[1,20],[4,0.5],[8,100],[99,30]],mean:11.125,peak:100,latest:30},
  ]})
  assert.equal(report.rows.length,4)
  assert.equal(report.reduced,true)
  const {count,min,avg,max} = stat(report,'cpu_percent')
  assert.deepEqual([count,min,avg,max],[900,0.5,11.125,100])
})

test('a full retained week exports only the union of the three 800-point curves',()=>{
  const count = 100_800
  const time = index=>end-(count-1-index)*5000
  const curves = [0,1,2].map(i=>{
    const points = []
    for (let j=0;j<count;j+=504) {
      points.push([time(j),50],[time(j+1+i),0],[time(j+10+i),100],[time(j+503),50])
    }
    return {points,mean:50,peak:100,latest:50}
  })
  const report = metricReport({start:end-168*hour,end,count,series:curves})
  assert.deepEqual([report.start,report.end],[time(0),end])
  assert.deepEqual(report.stats.map(s=>s.count),[count,count,count])
  const rows = csvRows(report)
  assert.equal(rows.length,1600)
  assert.ok(rows.every(row=>row.length===12))
  for (let i=1;i<=3;i++) assert.equal(rows.filter(row=>row[i]!=='').length,800)
})

test('live enrichment requires matching time, successful history write and consistent values',()=>{
  for (const patch of [{timestamp:end-1},{historyError:'模拟写入失败'},{cpu:9},{memoryUsed:3},{diskUsed:8}]) {
    const report = metricReport(single,{...reading,...patch})
    assert.equal(metricsCsv(report.rows),metricsCsv(metricReport(single).rows))
  }
})

test('a partially populated live sample keeps other known fields and never fills absent ones with zero',()=>{
  const partial = {...reading,memoryUsed:undefined,load:[0.25,NaN],uptime:undefined}
  const report = metricReport(single,partial)
  assert.deepEqual(csvRows(report)[0].slice(4),['0.25','','','','','8','0','40'])
  assert.equal(stat(report,'load_1m').avg,0.25)
  assert.equal(stat(report,'load_5m'),undefined)
})

test('untyped values never become text or formulas in numeric columns',()=>{
  const report = metricReport(single,{...reading,load:['=1+1',null,0],uptime:'42',extra:'ignored'})
  assert.deepEqual(csvRows(report)[0].slice(4,8),['','','0',''])
  assert.equal(stat(report,'load_1m'),undefined)
  assert.equal(stat(report,'load_15m').avg,0)
  assert.equal(stat(report,'uptime_seconds'),undefined)
})

test('a sparse timestamp must have a comparable metric before accepting live details',()=>{
  const sparse = {...single,series:[series([]),single.series[1]]}
  const matched = metricReport(sparse,reading)
  assert.deepEqual(csvRows(matched)[0].slice(1,5),['','25','','0'])
  const unknown = metricReport(sparse,{...reading,memoryTotal:undefined})
  assert.deepEqual(csvRows(unknown)[0].slice(1,5),['','25','',''])
})

test('only matching points retain prior details across refreshes, including partial load series',()=>{
  const first = metricReport(single,reading)
  const trend = {...single,end:end+10,count:2,series:[
    series([[end,reading.cpu],[end+10,5]]),series([[end,25],[end+10,25]]),series([[end,0],[end+10,0]]),
  ]}
  const next = {...reading,timestamp:end+10,cpu:5,load:[2],uptime:10}
  const second = metricReport(trend,next,first.rows)
  assert.equal(stat(second,'load_1m').avg,1)
  assert.equal(stat(second,'load_5m').count,1)
  assert.equal(stat(second,'uptime_seconds').avg,5)
  assert.equal(first.rows.length,1)
  const pruned = metricReport({...trend,start:end+1},undefined,second.rows)
  assert.equal(pruned.rows.length,1)
  assert.equal(stat(pruned,'uptime_seconds').min,10)
  const changed = metricReport({...single,series:[series([[end,1]])]},undefined,first.rows)
  assert.equal(stat(changed,'uptime_seconds'),undefined)
  assert.equal(metricReport({...trend,count:0,series:null},next,second.rows).rows.length,0)
})

test('CSV escapes commas, quotes and either line break, preserving spaces, zeros and Unicode',()=>{
  assert.deepEqual(['a,b','a"b','\r','\n','a,\r\n"b"',' 你好 ',0,null,undefined,NaN,Infinity].map(csvCell),
    ['"a,b"','"a""b"','"\r"','"\n"','"a,\r\n""b"""',' 你好 ','0','','','',''])
})

test('display rounds the final binary value to two decimals with toFixed, never each input or CSV',()=>{
  assert.deepEqual([0,1.125,1.005,2/3].map(formatStatistic),['0.00','1.13','1.00','0.67'])
  const report = metricReport({start:0,end:2,count:2,series:[series([[0,1.124],[2,1.125]])]})
  assert.equal(formatStatistic(stat(report,'cpu_percent').avg),'1.12')
  assert.deepEqual(csvRows(report).map(row=>row[1]),['1.124','1.125'])
})
