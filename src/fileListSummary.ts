import type { Entry } from './api'

export function fileListSummary(entries:readonly Entry[], selected:ReadonlySet<string>) {
  const counts = {file:0,dir:0,other:0}
  let totalBytes = 0n
  let largest:Pick<Entry,'name'|'size'> | null = null
  let selectedCount = 0
  let selectedBytes = 0n
  for (const {kind,name,size} of entries) {
    counts[kind]++
    if (kind!=='file') continue
    const length = BigInt(size)
    totalBytes += length
    if (!largest || size>largest.size) largest = {name,size}
    if (selected.has(name)) {
      selectedCount++
      selectedBytes += length
    }
  }
  return {total:entries.length,counts,totalBytes,largest,selectedCount,selectedBytes}
}

export function fileListExportHint(entries:readonly Entry[] | undefined, loading:boolean) {
  if (loading) return '正在读取目录，暂时无法导出'
  if (!entries) return '尚未加载目录，无法导出'
  if (!entries.length) return '空目录，无法导出'
  return null
}

export function fileModifiedDate(seconds:number | null) {
  if (seconds===null || !Number.isFinite(seconds) || Math.abs(seconds)>8.64e12) return null
  return new Date(seconds*1000)
}

function csvCell(value:string | number) {
  let text = String(value)
  // Neutralize formula prefixes even after leading whitespace or invisible characters.
  if (/^[\s\p{Cf}\p{Cc}]*[=+@＝＋＠－\t\r\n-]/u.test(text)) text = "'"+text
  return /[",\r\n]/.test(text) ? '"'+text.replaceAll('"','""')+'"' : text
}

export function fileListCsv(entries:readonly Entry[]) {
  const lines = ['名称,类型,大小 (B),修改时间 (UTC)']
  for (const {name,kind,size,modified} of entries) {
    lines.push([
      name,kind,kind==='file' ? size : '',fileModifiedDate(modified)?.toISOString() ?? '',
    ].map(csvCell).join(','))
  }
  return lines.join('\r\n')+'\r\n'
}

export function fileListFileName(now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `harbor-file-list-${date}.csv`
}
