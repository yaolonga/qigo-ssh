import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { auditCategories } from '../src/api.ts'
import { allAudits, filterAudit } from '../src/auditFilter.ts'

// Match Vite's extensionless TypeScript imports under Node 22.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(['./api','./auditFilter','./auditSort'].includes(id)?id+'.ts':id,ctx) }"
))
const { auditTrend } = await import('../src/auditTrend.ts')
const { auditSummary } = await import('../src/auditSummary.ts')
const { sortAudit } = await import('../src/auditSort.ts')

process.env.TZ = 'America/New_York'
const loadedAt = new Date(2026,0,3,12).getTime()
const midnight = new Date(2026,0,3).getTime()
const first = new Date(2025,11,28).getTime()
const dates = ['2025-12-28','2025-12-29','2025-12-30','2025-12-31','2026-01-01','2026-01-02','2026-01-03']
const event = (timestamp,patch={})=>Object.freeze({
  timestamp,source:'desktop',processId:42,category:'terminal',action:'connect',
  serverId:null,serverName:null,success:true,summary:'示例操作',...patch,
})
const fail = timestamp=>event(timestamp,{success:false})
const cancel = timestamp=>event(timestamp,{category:'sftp',action:'cancelDownload',success:false})
const trend = rows=>auditTrend(rows,loadedAt)
const empty = date=>({date,total:0,success:0,failed:0,cancelled:0,failureRate:0})

test('空快照跨年补齐七个本地日期，无峰值或连续失败',()=>{
  assert.deepEqual(trend([]),{days:dates.map(empty),invalidTime:0,outside:0,peak:null,streak:null})
})

test('含首日零点和读取时刻，前后各差一毫秒的记录单列为时段外',()=>{
  const rows = [event(first-1),event(first),fail(midnight-1),cancel(midnight),event(loadedAt),fail(loadedAt+1)]
  const stats = trend(rows)
  assert.equal(stats.outside,2)
  assert.equal(stats.invalidTime,0)
  assert.deepEqual(stats.days.map(day=>day.total),[1,0,0,0,0,1,2])
  assert.equal(stats.days[5].failed,1)
  assert.equal(stats.days[6].cancelled,1)
  assert.equal(stats.days[6].success,1)
  assert.equal(stats.peak.date,dates[6])
  const week = filterAudit(rows,{...allAudits,range:'week'},loadedAt,auditCategories)
  assert.equal(week.length,4)
  assert.deepEqual(trend(week).days,stats.days)
})

test('同一 UTC 日期的相邻毫秒按本地午夜分开，闰日保留',()=>{
  const before = Date.parse('2024-03-01T04:59:59.999Z')
  const {days} = auditTrend([fail(before),event(before+1)],before+1)
  assert.deepEqual(days.slice(-2).map(d=>[d.date,d.success,d.failed]),[['2024-02-29',0,1],['2024-03-01',1,0]])
})

test('尼泊尔时区（UTC+05:45）按本地午夜跨年',t=>{
  const original = process.env.TZ
  t.after(()=>{ process.env.TZ = original })
  process.env.TZ = 'Asia/Kathmandu'
  const start = Date.parse('2025-12-31T18:15:00Z')
  const {days} = auditTrend([event(start-1),cancel(start)],start)
  assert.deepEqual(days.slice(-2).map(d=>[d.date,d.cancelled]),[['2025-12-31',0],['2026-01-01',1]])
})

test('春季跳时的 23 小时日从本地零点到下个零点，连续失败不断开',()=>{
  const start = new Date(2026,2,8).getTime()
  const end = new Date(2026,2,9).getTime()
  assert.equal(end-start,23*3600000)
  const {days,streak} = auditTrend([fail(start-1),fail(start),event(end-1),fail(end)],end)
  assert.deepEqual(days.slice(-3).map(d=>[d.date,d.total]),[['2026-03-07',1],['2026-03-08',2],['2026-03-09',1]])
  assert.deepEqual(streak,{start:'2026-03-07',end:'2026-03-09',days:3})
})

test('秋季回拨的 25 小时日含两次 01:30，七日首尾不偏移',()=>{
  const start = new Date(2026,10,1).getTime()
  const end = new Date(2026,10,2).getTime()
  assert.equal(end-start,25*3600000)
  const {days} = auditTrend([
    event(start),fail(Date.parse('2026-11-01T01:30:00-04:00')),fail(Date.parse('2026-11-01T01:30:00-05:00')),
    event(end-1),event(end),
  ],end)
  assert.equal(days[0].date,'2026-10-27')
  assert.deepEqual(days[5],{date:'2026-11-01',total:4,success:2,failed:2,cancelled:0,failureRate:50})
  assert.equal(days[6].date,'2026-11-02')
})

test('非法时间不强转、不入桶，也不计入时段外',()=>{
  const invalid = [undefined,null,true,'',String(loadedAt),NaN,Infinity,-Infinity,-1,loadedAt+0.5,8640000000000001]
  const result = trend(invalid.map(fail))
  assert.deepEqual(result,{...trend([]),invalidTime:invalid.length})
  assert.throws(()=>auditTrend([],NaN),RangeError)
})

test('Unix 毫秒下限与 Date 上限均有效，合法的远期记录不能挪动窗口',()=>{
  const max = 8640000000000000
  const rows = [event(0),fail(max)]
  assert.deepEqual(trend(rows),{...trend([]),outside:2})
  assert.equal(auditTrend(rows,0).peak.date,'1969-12-31')
  assert.equal(auditTrend(rows,max).peak.failed,1)
})

test('取消优先于成败，只认 SFTP 取消动作，恢复和超限沿用原汇总口径',()=>{
  const rows = [
    cancel(midnight),event(midnight,{category:'sftp',action:'cancelUpload'}),
    event(midnight,{category:'metrics',action:'recovered'}),
    event(midnight,{category:'metrics',action:'threshold',success:false}),
    event(midnight,{category:'terminal',action:'cancelUpload'}),
    event(midnight,{category:'other',action:'cancelDownload',success:false}),
  ]
  const day = trend(rows).days[6]
  assert.deepEqual(day,{date:dates[6],total:6,success:2,failed:2,cancelled:2,failureRate:33})
  const summary = auditSummary(rows,auditCategories)
  for (const key of ['success','failed','cancelled']) assert.equal(day[key],summary[key].count)
  assert.equal(day.failureRate,summary.failed.percent)
})

test('全成功、全失败、全取消和空日的失败率分别为 0%、100%、0%、0%',()=>{
  const {days,streak} = trend([event(first),fail(midnight-1),cancel(midnight)])
  assert.deepEqual(days.map(d=>d.failureRate),[0,0,0,0,0,100,0])
  assert.equal(streak,null)
})

test('失败率逐日四舍五入，恰好半个百分点向上取整',()=>{
  const rows = [fail(first),...Array(7).fill(event(first)),event(midnight),...Array(7).fill(fail(midnight))]
  assert.deepEqual(trend(rows).days.map(d=>d.failureRate),[13,0,0,0,0,0,88])
})

test('失败率舍入成 0% 仍按真实失败数计算连续天数，较短的新段不覆盖最长段',()=>{
  const times = dates.map(date=>Date.parse(date+'T08:00:00'))
  const rows = [0,1,2,5,6].map(i=>fail(times[i]))
  const {days,streak} = trend([...rows,...Array(200).fill(event(times[1]))])
  assert.equal(days[1].failureRate,0)
  assert.deepEqual(streak,{start:dates[0],end:dates[2],days:3})
})

test('峰值比总量，含取消，等量取最近一天，单日多次失败不算连续',()=>{
  const rows = [fail(first),fail(first),cancel(midnight-1),cancel(midnight-1),event(midnight)]
  const {peak,streak} = trend(rows)
  assert.deepEqual(peak,{date:dates[5],total:2,success:0,failed:0,cancelled:2,failureRate:0})
  assert.equal(streak,null)
})

test('混合日只要有失败就延续，空日、纯成功或纯取消截断，等长取最近一段',()=>{
  const times = dates.map(date=>Date.parse(date+'T08:00:00'))
  const rows = [0,1,3,4].map(i=>fail(times[i]))
  rows.push(event(times[3]),cancel(times[4]))
  for (const gap of [[],[event(times[2])],[cancel(times[2])]]) {
    assert.deepEqual(trend([...rows,...gap]).streak,{start:dates[3],end:dates[4],days:2})
  }
  assert.deepEqual(trend([...rows,fail(times[2]),fail(times[6])]).streak,{start:dates[0],end:dates[4],days:5})
  assert.deepEqual(trend(times.map(fail)).streak,{start:dates[0],end:dates[6],days:7})
})

test('跨多页的同毫秒重复各自计数，乱序、只读输入与明细零匹配不影响快照',()=>{
  const one = event(midnight,{source:'mcp'})
  const rows = Object.freeze([...Array(165).fill(one),fail(first),cancel(loadedAt),fail(-1),event(0)])
  const stats = trend(rows)
  assert.equal(stats.peak.total,166)
  assert.equal(stats.days.reduce((sum,d)=>sum+d.total,0)+stats.invalidTime+stats.outside,rows.length)
  const sorted = sortAudit(rows,{column:'timestamp',descending:false})
  assert.deepEqual(trend(sorted),stats)
  assert.deepEqual(trend([...rows].reverse()),stats)
  assert.deepEqual(filterAudit(rows,{...allAudits,source:'mcp',result:'failed'},loadedAt,auditCategories),[])
  assert.deepEqual(trend(rows),stats)
})

test('只读取时间、类别、动作与成败，结果不携带命令、文件名或其他明细',()=>{
  const row = event(midnight,{category:'sftp',command:'demo-command',fileName:'demo-name',serverId:'demo-id'})
  const guarded = new Proxy(row,{get(target,key) {
    assert.ok(['timestamp','category','action','success'].includes(key),'读取了 '+String(key))
    return target[key]
  }})
  const stats = trend([guarded])
  assert.deepEqual(stats,trend([event(midnight)]))
  assert.doesNotMatch(JSON.stringify(stats),/demo-|示例|command|fileName|serverId|summary|timestamp/)
})
