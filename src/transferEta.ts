import type { Progress, Transfer, TransferSnapshot } from './api'

export type TransferSpeeds = { running:ReadonlyMap<string,number>; queue:number }

function validSpeed(speed:number) {
  return Number.isFinite(speed) && speed>0
}

// One sample per accepted snapshot. Never carry speed across a stop or retry.
export function smoothTransferSpeeds({rows,progress}:TransferSnapshot, previous?:TransferSpeeds):TransferSpeeds {
  const running = new Map<string,number>()
  let raw = 0, queue = 0
  for (const {phase,id,progress:{speed}} of rows) {
    if (phase!=='running' || !validSpeed(speed)) continue
    const last = previous?.running.get(id)
    const rate = last===undefined ? speed : last+(speed-last)*0.25
    running.set(id,rate)
    raw += speed
    queue += rate
  }
  // Sum live rates so finished jobs disappear immediately. Respect a missing
  // or saturated aggregate if it differs from the sum in the snapshot.
  if (!validSpeed(progress.speed)) queue = 0
  else if (raw!==progress.speed || !Number.isFinite(queue)) queue = progress.speed
  return {running,queue}
}

function remainingBytes({total,bytes,percent}:Progress) {
  if (percent===100) return 0n
  if (total==null || !Number.isInteger(total) || total<0 || !Number.isInteger(bytes) || bytes<0) return null
  return bytes>=total ? 0n : BigInt(total)-BigInt(bytes)
}

function seconds(remaining:bigint | null, speed:number) {
  if (remaining===null) return null
  if (remaining===0n) return 0
  if (!validSpeed(speed)) return null
  // Keep the final partial second even when the byte sum exceeds 2^53.
  const estimate = Number.isInteger(speed)
    ? Number(1n+(remaining-1n)/BigInt(speed))
    : Math.ceil(Number(remaining)/speed)
  return Number.isFinite(estimate) ? estimate : null
}

export function transferEta(progress:Progress, speed=progress.speed) {
  return seconds(remainingBytes(progress),speed)
}

export function queueEta(rows:readonly Transfer[], speed:number) {
  if (!validSpeed(speed)) return null
  let remaining:bigint | null = null
  for (const row of rows) {
    if (row.phase!=='waiting' && row.phase!=='running') continue
    const bytes = remainingBytes(row.progress)
    if (bytes===null) return null
    remaining = (remaining ?? 0n)+bytes
  }
  return seconds(remaining,speed)
}

export function formatEta(seconds:number | null) {
  if (seconds==null || !Number.isFinite(seconds) || seconds<0) return '—'
  const time = Math.ceil(seconds)
  if (time<60) return time+' 秒'
  if (time>=1000*3600) return '≥1000 小时'
  const hours = Math.floor(time/3600)
  const minutes = Math.floor(time/60)%60
  const rest = time%60
  return [hours && hours+' 小时',minutes && minutes+' 分',rest && rest+' 秒'].filter(Boolean).join(' ')
}
