const second = 1_000
const minute = 60*second
const hour = 60*minute

type SnapshotAge = {label:string; freshness:'fresh'|'normal'|'stale'}

function relativeLabel(time:Date, now:Date, elapsed:number) {
  // A local midnight can be just milliseconds away. A clock rollback, even
  // across midnight, should still read as zero elapsed time.
  if (elapsed>0 && time.toDateString()!==now.toDateString()) {
    const year = String(time.getFullYear()).padStart(4,'0')
    const month = String(time.getMonth()+1).padStart(2,'0')
    const day = String(time.getDate()).padStart(2,'0')
    return `${year}-${month}-${day}`
  }
  if (elapsed<second) return '刚刚'
  if (elapsed<minute) return Math.floor(elapsed/second)+' 秒前'
  if (elapsed<hour) return Math.floor(elapsed/minute)+' 分钟前'
  return Math.floor(elapsed/hour)+' 小时前'
}

export function snapshotAge(time:Date, now:Date):SnapshotAge|null {
  const elapsed = Math.max(0,now.getTime()-time.getTime())
  if (!Number.isFinite(elapsed)) return null

  // One minute covers two display ticks. Allow a short inspection without
  // prompting, then flag volatile lists (e.g. processes) after five minutes.
  const freshness = elapsed<minute ? 'fresh' : elapsed<=5*minute ? 'normal' : 'stale'
  return {label:relativeLabel(time,now,elapsed),freshness}
}
