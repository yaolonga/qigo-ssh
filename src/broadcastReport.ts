import type { address } from './api'
import type { broadcastCounts, Outcome } from './broadcast'

export type BroadcastFormat = 'txt' | 'csv'

export function broadcastSummary({succeeded,failed}:ReturnType<typeof broadcastCounts>) {
  const total = succeeded+failed
  const successPercent = total ? Math.round(succeeded*100/total) : 0
  return {total,succeeded,failed,successPercent}
}

function textCell(text:string) {
  // Keep each target on one line, with tabs only between columns.
  return text.replaceAll('\t','\\t').replaceAll('\r','\\r').replaceAll('\n','\\n')
    .replaceAll('\u0085','\\u0085').replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029')
}

function csvCell(text:string) {
  // Quoting a CSV cell alone does not stop spreadsheet formula evaluation.
  if (/^[\s\p{Cf}\p{Cc}]*[=+@＝＋＠－\t\r\n-]/u.test(text)) text = "'"+text
  return /[",\r\n]/.test(text) ? '"'+text.replaceAll('"','""')+'"' : text
}

export function broadcastReport(rows:readonly Outcome[], format:BroadcastFormat, formatAddress:typeof address) {
  if (!rows.length) return ''
  const csv = format==='csv'
  const lines = csv ? ['连接名,地址,结果,失败原因'] : []
  for (const {target:{profile},error} of rows) {
    // Only the displayed identity and dispatchBroadcast's local diagnostic belong here.
    const fields = [profile.name,formatAddress(profile),error?'失败':'成功',error ?? '']
    lines.push(csv ? fields.map(csvCell).join(',') : fields.map(textCell).join('\t'))
  }
  return csv ? lines.join('\r\n')+'\r\n' : lines.join('\n')
}

export function broadcastFileName(format:BroadcastFormat, now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `harbor-broadcast-${date}.${format}`
}
