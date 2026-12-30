import type { Transfer } from './api'

function amounts() {
  return {count:0,bytes:0n,knownTotal:0n,creditedBytes:0n,unknown:0}
}

function group() {
  return {
    ...amounts(),
    phases:{waiting:amounts(),running:amounts(),completed:amounts(),failed:amounts(),cancelled:amounts()},
  }
}

function withRates(value:ReturnType<typeof group>) {
  const {count,phases,creditedBytes,knownTotal} = value
  const share = (n:number) => count ? Math.round(n*100/count) : 0
  return {
    ...value,
    taskPercent:share(phases.completed.count),
    failedPercent:share(phases.failed.count),
    cancelledPercent:share(phases.cancelled.count),
    // Truncate before converting to Number so one missing byte never rounds up to 100%.
    bytePercent:knownTotal ? Number(100n*creditedBytes/knownTotal) : null,
  }
}

function byteCount(value:number | null) {
  return value!=null && Number.isInteger(value) && value>=0 ? BigInt(value) : null
}

// Use the same rows as the visible list and CSV, independent of their order.
export function summarizeTransfers(rows:readonly Transfer[]) {
  const all = group()
  const directions = {upload:group(),download:group()}
  for (const row of rows) {
    const direction = directions[row.direction]
    const phase = row.conflict ? 'waiting' : row.phase
    const bytes = byteCount(row.progress.bytes) ?? 0n
    const total = byteCount(row.progress.total)
    // Keep actual traffic, including partial failures and cancellations. Only
    // known sizes contribute to the ratio, capped per file before summing.
    for (const part of [all,direction,all.phases[phase],direction.phases[phase]]) {
      part.count++
      part.bytes += bytes
      if (total===null) part.unknown++
      else {
        part.knownTotal += total
        part.creditedBytes += bytes>total ? total : bytes
      }
    }
  }
  return {all:withRates(all),upload:withRates(directions.upload),download:withRates(directions.download)}
}
