import type { Transfer } from './api'
import type { TransferFilter } from './transferList'

export const phases = {all:'全部',waiting:'等待',running:'传输中',completed:'已完成',failed:'失败',cancelled:'已取消'}
export const directions = {all:'全部方向',upload:'上传',download:'下载'}

export function transferStatus(row:Transfer) {
  return row.conflict ? '等待选择' : phases[row.phase]
}

// transferList counts the full queue, including conflicts in the waiting group.
export function transferSummary(counts:Readonly<Record<TransferFilter,number>>) {
  const share = (count:number) => ({count,percent:counts.all ? Math.round(count*100/counts.all) : 0})
  return {
    all:share(counts.all),waiting:share(counts.waiting),running:share(counts.running),
    completed:share(counts.completed),failed:share(counts.failed),cancelled:share(counts.cancelled),
  }
}

// Include partial transfers even when the progress meter excludes the job.
export function transferTotals(rows:readonly Transfer[]) {
  let bytes = 0n
  let knownTotal = 0n
  let unknown = 0
  for (const {progress} of rows) {
    bytes += BigInt(progress.bytes)
    if (progress.total==null) unknown++
    else knownTotal += BigInt(progress.total)
  }
  return {bytes,knownTotal,unknown}
}

function csvCell(value:string | number) {
  let text = String(value)
  // Quoting delimiters alone does not prevent spreadsheet formula evaluation.
  if (/^[\s\p{Cf}\p{Cc}]*[=+@＝＋＠－\t\r\n-]/u.test(text)) text = "'"+text
  return /[",\r\n]/.test(text) ? '"'+text.replaceAll('"','""')+'"' : text
}

export function transferCsv(matches:readonly Transfer[]) {
  const lines = ['方向,连接名,本地文件名,远程文件名,大小 (B),已传 (B),进度 (%),状态,速度 (B/s)']
  for (const row of matches) {
    // The snapshot exposes source and destination names only, without directories.
    const upload = row.direction==='upload'
    const p = row.progress
    lines.push([
      directions[row.direction],row.serverName,upload ? row.name : row.destination,
      upload ? row.destination : row.name,p.total ?? '',p.bytes,p.percent ?? '',transferStatus(row),p.speed,
    ].map(csvCell).join(','))
  }
  return lines.join('\r\n')+'\r\n'
}

export function transferFileName(now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `harbor-transfers-${date}.csv`
}
