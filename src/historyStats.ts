const format = 'harbor-metric-history-summary'
const version = 1

export const historyMetrics = ['cpu','memory','disk'] as const
export type HistoryMetric = typeof historyMetrics[number]
export type HistoryHours = 1 | 24 | 168

type MetricRow = {
  timestamp: unknown
  cpu?: unknown
  memory?: unknown
  disk?: unknown
}

export type HistoryStatsInput = {
  rows: readonly MetricRow[]
  sampleCount: unknown
  reduced: boolean
}

export type HistoryMetricStats = {
  count: number
  min: number
  max: number
  avg: number
  peakAt: number
}

export type HistoryStats = {
  sampleCount: number
  pointCount: number
  reduced: boolean
  hasData: boolean
  metrics: Record<HistoryMetric, HistoryMetricStats | null>
}

function validUsage(value: unknown): value is number {
  return typeof value==='number' && Number.isFinite(value) && value>=0 && value<=100
}

function validTimestamp(value: unknown): value is number {
  return typeof value==='number' && Number.isSafeInteger(value) && value>=0 && value<=8_640_000_000_000_000
}

function record(value: unknown): value is Record<string,unknown> {
  return typeof value==='object' && value!==null
}

// Keep the summary's numeric precision aligned with the existing interval
// statistics, which use Number.toFixed(2) only when displaying a value.
export function roundHistoryValue(value: number) {
  return Number(value.toFixed(2))
}

function metricStats(rows: readonly MetricRow[], metric: HistoryMetric): HistoryMetricStats | null {
  let count = 0
  let sum = 0
  let min = Infinity
  let max = -Infinity
  let peakAt: number | undefined
  for (const row of rows) {
    if (!record(row) || !validTimestamp(row.timestamp) || !validUsage(row[metric])) continue
    const value = row[metric]
    count++
    sum += value
    min = Math.min(min,value)
    if (value>max || (value===max && (peakAt===undefined || row.timestamp<peakAt))) {
      max = value
      peakAt = row.timestamp
    }
  }
  if (!count || peakAt===undefined) return null
  return {
    count,
    min:roundHistoryValue(min),
    max:roundHistoryValue(max),
    avg:roundHistoryValue(sum/count),
    peakAt,
  }
}

function sampleCount(value: unknown, fallback: number) {
  return typeof value==='number' && Number.isSafeInteger(value) && value>=0 ? value : fallback
}

export function summarizeHistory(input: HistoryStatsInput): HistoryStats {
  const source = input ?? {rows:[],sampleCount:0,reduced:false}
  const rows = Array.isArray(source.rows) ? source.rows : []
  const pointCount = rows.filter(row=>record(row) && validTimestamp(row.timestamp)).length
  const metrics = Object.fromEntries(historyMetrics.map(metric=>[metric,metricStats(rows,metric)])) as Record<HistoryMetric,HistoryMetricStats | null>
  return {
    sampleCount:sampleCount(source.sampleCount,rows.length),
    pointCount,
    reduced:source.reduced===true,
    hasData:historyMetrics.some(metric=>metrics[metric]!==null),
    metrics,
  }
}

function validHours(hours: unknown): hours is HistoryHours {
  return hours===1 || hours===24 || hours===168
}

function validDate(now: Date): now is Date {
  return now instanceof Date && Number.isFinite(now.getTime())
}

function metricExport(stat: HistoryMetricStats | null) {
  return stat ? {
    min:stat.min,
    max:stat.max,
    avg:stat.avg,
    peakAt:new Date(stat.peakAt).toISOString(),
  } : {min:null,max:null,avg:null,peakAt:null}
}

export function serializeHistoryStats(summary: HistoryStats, hours: HistoryHours, now: Date) {
  if (!validHours(hours)) throw Error('指标历史时段无效')
  if (!validDate(now)) throw Error('导出时间无效')
  if (!summary || !summary.hasData) throw Error('没有可导出的指标历史')
  const metrics = Object.fromEntries(historyMetrics.map(metric=>[metric,metricExport(summary.metrics[metric])]))
  return JSON.stringify({
    format,version,exportedAt:now.toISOString(),hours,
    sampleCount:summary.sampleCount,metrics,
  },null,2)
}

export function historyStatsFileName(hours: HistoryHours, now: Date) {
  if (!validHours(hours)) throw Error('指标历史时段无效')
  if (!validDate(now)) throw Error('导出时间无效')
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `${format}-${hours}h-${date}.json`
}
