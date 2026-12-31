import { historyMetrics, type HistoryMetric, type HistoryStatsInput } from './historyStats'
import { metricGaps } from './metricGaps'

// Both thresholds are in percentage points, independent of alert settings.
export const slopeThreshold = 1
export const jumpThreshold = 20

// Allow only floating-point noise at the inclusive boundaries. For example,
// 64.02 - 44.02 evaluates to 19.999999999999993. Keep the original values.
const reaches = (change:number, limit:number) => Math.abs(change)>=limit-1e-12

type Jump = { timestamp:number; from:number; to:number; delta:number }
type Rows = HistoryStatsInput['rows']

function percentile(sorted: number[], p: number) {
  const index = (sorted.length-1)*p
  const low = Math.floor(index)
  return sorted[low] + (sorted[Math.ceil(index)]-sorted[low])*(index-low)
}

function analyze(rows: Rows, metric: HistoryMetric, maxStep: number) {
  const values: number[] = []
  const jumps: Jump[] = []
  let sum = 0, peak = -Infinity, peakAt = 0, segments = 0
  let run: { start:number; last:number; value:number; count:number; meanMs:number; meanValue:number } | undefined
  let xx = 0, xy = 0
  for (const row of rows) {
    const time = row?.timestamp
    const value = row?.[metric]
    if (typeof time!=='number' || !Number.isSafeInteger(time) || time<0 || time>8_640_000_000_000_000 ||
        typeof value!=='number' || !Number.isFinite(value) || value<0 || value>100) {
      run = undefined
      continue
    }
    values.push(value)
    sum += value
    if (value>peak || (value===peak && time<peakAt)) {
      peak = value
      peakAt = time
    }
    if (!run || time<run.last || time-run.last>maxStep) {
      segments++
      run = {start:time,last:time,value,count:1,meanMs:0,meanValue:value}
      continue
    }
    const delta = value-run.value
    if (time>run.last && reaches(delta,jumpThreshold)) {
      jumps.push({timestamp:time,from:run.value,to:value,delta})
    }

    // Online centered sums for a shared least-squares slope with one intercept
    // per run. Subtract the origin before averaging even for 1 ms intervals.
    const dx = time-run.start-run.meanMs
    const dy = value-run.meanValue
    const weight = run.count/(run.count+1)
    xx += weight*dx*dx
    xy += weight*dx*dy
    run.count++
    run.meanMs += dx/run.count
    run.meanValue += dy/run.count
    run.last = time
    run.value = value
  }

  values.sort((a,b)=>a-b)
  const count = values.length
  const slopePerHour = xx===0 ? null : xy*3_600_000/xx
  const direction = slopePerHour===null ? 'insufficient' :
    !reaches(slopePerHour,slopeThreshold) ? 'flat' : slopePerHour>0 ? 'up' : 'down'
  return {
    metric,count,segments,slopePerHour,direction,jumps,
    stats:count ? {mean:sum/count,peak,peakAt,p50:percentile(values,0.5),p95:percentile(values,0.95)} : null,
  } as const
}

// metricReport already clips to the selected window and preserves duplicate
// milliseconds in input order. Missing cells break only the affected series.
export function metricTrend(rows: Rows, gaps = metricGaps(rows.map(row=>row?.timestamp))) {
  const maxStep = gaps.medianIntervalMs===null ? Infinity : gaps.medianIntervalMs*2.5
  return historyMetrics.map(metric=>analyze(rows,metric,maxStep))
}
