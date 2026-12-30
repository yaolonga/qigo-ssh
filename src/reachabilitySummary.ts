import { reachabilityBand } from './reachabilityBands'
import type { reachabilityView } from './reachabilityFilter'

type View = ReturnType<typeof reachabilityView>
type Row = View['rows'][number]
type Slowest = Pick<Row,'id'|'name'|'host'|'port'|'isJump'|'checkedName'> & {
  status:'reachable'|'unreachable'
  latencyMs:number
}

// The saved-ID view already excludes deleted connections and old replies on retry.
// Reuse its completed-only percentages, including unknown outcomes in the denominator.
export function reachabilitySummary({rows,summary}:View) {
  const completed = summary.all.count
  const statuses = {
    all:{count:rows.length},
    reachable:summary.reachable,
    unreachable:summary.unreachable,
    unknown:summary.unknown,
    unchecked:{count:rows.length-completed},
  }
  const samples:number[] = []
  let slowest:Slowest|null = null
  for (const row of rows) {
    const {status,latencyMs} = row
    if ((status!=='reachable' && status!=='unreachable') || latencyMs==null || reachabilityBand(row)==='unknown') continue
    samples.push(latencyMs)
    // Strict comparison keeps the first saved target on a tie, like latency descending.
    if (!slowest || latencyMs>slowest.latencyMs) {
      const {id,name,host,port,isJump,checkedName} = row
      slowest = {id,name,host,port,isJump,checkedName,status,latencyMs}
    }
  }
  samples.sort((a,b)=>a-b)
  const sampleCount = samples.length
  const mid = Math.floor(sampleCount/2)
  // Average the middle pair for even samples. P95 uses nearest rank (one-based).
  const medianMs = !sampleCount ? null : sampleCount%2 ? samples[mid] : (samples[mid-1]+samples[mid])/2
  const p95Ms = sampleCount ? samples[Math.ceil(95*sampleCount/100)-1] : null
  return {completed,statuses,sampleCount,medianMs,p95Ms,slowest}
}

export const expiryMinutes = 5

// Time changes independently of the snapshot. Ticking need not sort the samples again.
export function expiredReachabilityCount(rows:readonly Row[], nowMs:number) {
  if (!Number.isFinite(nowMs)) return 0
  const cutoff = nowMs-expiryMinutes*60_000
  let expired = 0
  for (const {status,time} of rows) {
    if (status==='unchecked' || status==='queued' || status==='running') continue
    if (time instanceof Date && time.getTime()<cutoff) expired++
  }
  return expired
}
