import type { AuditEvent } from './api'
import { auditResult } from './auditFilter'
import { validAuditTime } from './auditSort'

type AuditDay = {
  date:string
  total:number
  success:number
  failed:number
  cancelled:number
  failureRate:number
}

function localDate(date:Date) {
  const pad = (n:number)=>String(n).padStart(2,'0')
  return [date.getFullYear(),pad(date.getMonth()+1),pad(date.getDate())].join('-')
}

/** Seven local calendar days ending at the snapshot read time, independent of the filter clock. */
export function auditTrend(events:readonly AuditEvent[], loadedAt:number) {
  if (!validAuditTime(loadedAt)) throw new RangeError('无效的审计快照时间')
  const buckets = new Map<number,AuditDay>()
  const cursor = new Date(loadedAt)
  for (let i=0; i<7; i++) {
    const start = cursor.setHours(0,0,0,0)
    buckets.set(start,{date:localDate(cursor),total:0,success:0,failed:0,cancelled:0,failureRate:0})
    // The previous local day ends just before midnight, even across offset changes.
    cursor.setTime(start-1)
  }

  let invalidTime = 0, outside = 0
  for (const event of events) {
    const {timestamp} = event
    if (!validAuditTime(timestamp)) { invalidTime++; continue }
    const day = buckets.get(new Date(timestamp).setHours(0,0,0,0))
    if (!day || timestamp>loadedAt) { outside++; continue }
    day.total++
    if (auditResult(event)==='取消') day.cancelled++
    else if (event.success) day.success++
    else day.failed++
  }

  const days = Array.from(buckets.values()).reverse()
  let peak:AuditDay | null = null
  let streak:{start:string; end:string; days:number} | null = null
  let run = 0
  for (const [i,day] of days.entries()) {
    if (day.total) {
      day.failureRate = Math.round(day.failed*100/day.total)
      // Prefer the most recent occurrence on ties, for both volume and consecutive failures.
      if (!peak || day.total>=peak.total) peak = day
    }
    run = day.failed ? run+1 : 0
    if (run>=2 && (!streak || run>=streak.days)) {
      streak = {start:days[i-run+1].date,end:day.date,days:run}
    }
  }
  return {days,invalidTime,outside,peak,streak}
}
