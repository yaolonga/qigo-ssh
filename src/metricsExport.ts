import type { Metric, Reading, Trend } from './api'

type Details = Pick<Reading,'memoryUsed'|'memoryTotal'|'diskUsed'|'diskTotal'|'load'|'uptime'>
type Row = { timestamp:number; details?:Details } & Partial<Record<Metric,number>>
const usage = ['cpu','memory','disk'] as const
const columns: [string,string,(row:Row)=>number | undefined][] = [
  ['cpu_percent','CPU (%)',row=>row.cpu],
  ['memory_percent','内存 (%)',row=>row.memory],
  ['disk_percent','根磁盘 (%)',row=>row.disk],
  ['load_1m','负载 (1 分钟)',row=>row.details?.load?.[0]],
  ['load_5m','负载 (5 分钟)',row=>row.details?.load?.[1]],
  ['load_15m','负载 (15 分钟)',row=>row.details?.load?.[2]],
  ['uptime_seconds','运行时间 (秒)',row=>row.details?.uptime],
  ['memory_used_bytes','内存已用 (B)',row=>row.details?.memoryUsed],
  ['memory_total_bytes','内存总量 (B)',row=>row.details?.memoryTotal],
  ['disk_used_bytes','根磁盘已用 (B)',row=>row.details?.diskUsed],
  ['disk_total_bytes','根磁盘总量 (B)',row=>row.details?.diskTotal],
]

function matches(row:Row, reading:Reading) {
  const ratio = (used:number,total:number)=>Number.isFinite(used) && Number.isFinite(total) && total>0
    ? 100*used/total : undefined
  const values = {
    cpu:reading.cpu,
    memory:ratio(reading.memoryUsed,reading.memoryTotal),
    disk:ratio(reading.diskUsed,reading.diskTotal),
  }
  const comparable = usage.filter(key=>row[key]!==undefined && Number.isFinite(values[key]))
  return comparable.length>0 && comparable.every(key=>row[key]===values[key])
}

// Each series is reduced independently. Join only exact timestamps, preserving
// the order of repeated samples within the same millisecond.
export function metricReport(trend:Trend, reading?:Reading, previous:readonly Row[] = []) {
  const byTime = new Map<number,Row[]>()
  if (trend.count>0) usage.forEach((key,i)=>{
    for (const [timestamp,value] of trend.series?.[i]?.points ?? []) {
      if (!Number.isSafeInteger(timestamp) || timestamp<0 || timestamp>8_640_000_000_000_000 ||
          !(timestamp>=trend.start && timestamp<=trend.end) || !Number.isFinite(value)) continue
      const group = byTime.get(timestamp) ?? []
      let row = group.find(r=>r[key]===undefined)
      if (!row) {
        row = {timestamp}
        group.push(row)
        byTime.set(timestamp,group)
      }
      row[key] = value
    }
  })

  // Only keep live details while the same unambiguous point is still present
  // in this panel. A failed write must never create or enrich a history row.
  for (const old of previous) {
    if (!old.details) continue
    const group = byTime.get(old.timestamp)
    if (group?.length===1 && usage.every(key=>group[0][key]===old[key])) {
      group[0].details = old.details
    }
  }
  if (reading && !reading.historyError) {
    const group = byTime.get(reading.timestamp)
    if (group?.length===1 && matches(group[0],reading)) {
      const {memoryUsed,memoryTotal,diskUsed,diskTotal,load,uptime} = reading
      group[0].details = {memoryUsed,memoryTotal,diskUsed,diskTotal,load,uptime}
    }
  }
  const rows = Array.from(byTime.values()).flat().sort((a,b)=>a.timestamp-b.timestamp)
  const stats = columns.map(([header,label,get],i)=>{
    let count=0, sum=0, min=Infinity, max=-Infinity
    for (const row of rows) {
      const value = get(row)
      if (value===undefined || !Number.isFinite(value)) continue
      count++
      sum+=value
      min=Math.min(min,value)
      max=Math.max(max,value)
    }
    if (!count) return undefined
    // Trend preserves both extrema but the mean of its displayed points can
    // be biased. Use the full-window aggregates only for an intact series.
    const series = i<usage.length && trend.series?.[i]
    if (series && count<trend.count && count===series.points.length &&
        Number.isFinite(series.mean) && Number.isFinite(series.peak)) {
      return {header,label,count:trend.count,min,avg:series.mean,max:series.peak}
    }
    return {header,label,count,min,avg:sum/count,max}
  }).filter(stat=>stat!==undefined)
  const reduced = !!trend.series?.some(series=>series?.points.length<trend.count)
  return {rows,stats,reduced,start:rows.at(0)?.timestamp,end:rows.at(-1)?.timestamp}
}

// Round only at display time. CSV retains the original numeric precision.
export const formatStatistic = (value:number) => value.toFixed(2)

export function csvCell(value:string | number | null | undefined) {
  if (value==null || (typeof value==='number' && !Number.isFinite(value))) return ''
  const text = String(value)
  return /[",\r\n]/.test(text) ? '"'+text.replaceAll('"','""')+'"' : text
}

export function metricsCsv(rows:readonly Row[]) {
  const lines = [['timestamp_iso',...columns.map(([header])=>header)].map(csvCell).join(',')]
  for (const row of rows) {
    const values = columns.map(([,,get])=>{
      const value = get(row)
      return Number.isFinite(value) ? value : undefined
    })
    lines.push([new Date(row.timestamp).toISOString(),...values].map(csvCell).join(','))
  }
  return lines.join('\r\n')+'\r\n'
}
