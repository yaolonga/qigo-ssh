import type { Entry } from './api'

export const fileColumns = {name:'名称',size:'大小',modified:'修改时间'}
export type FileColumn = keyof typeof fileColumns
export type FileSort = {column:FileColumn; descending:boolean} | null

export function nextFileSort(current:FileSort, column:FileColumn) {
  return {column,descending:current?.column===column && !current.descending}
}

export function fileSize({kind,size}:Entry) {
  return kind==='file' && Number.isInteger(size) && size>=0 ? size : null
}

// The summary and CSV expect integer lengths. Keep the original entry for sorting and transfers.
export function withFileSize(entry:Entry) {
  return entry.kind==='file' && fileSize(entry)===null ? {...entry,size:0} : entry
}

function sortValue(entry:Entry, column:'size' | 'modified') {
  if (column==='size') return fileSize(entry)
  // Match fileModifiedDate's Unix seconds range, including dates before 1970.
  const seconds = entry.modified
  return seconds!==null && Number.isFinite(seconds) && Math.abs(seconds)<=8.64e12 ? seconds : null
}

export function sortFiles(entries:readonly Entry[], sort:FileSort) {
  if (!sort) return entries
  const direction = sort.descending ? -1 : 1
  return [...entries].sort((a,b)=>{
    if ((a.kind==='dir') !== (b.kind==='dir')) return a.kind==='dir' ? -1 : 1
    const byName = a.name<b.name ? -1 : a.name>b.name ? 1 : 0
    if (sort.column==='name') return direction*byName
    const left = sortValue(a,sort.column)
    const right = sortValue(b,sort.column)
    if (left===right) return byName
    if (left===null) return 1
    if (right===null) return -1
    return direction*(left-right)
  })
}

export function selectedPercent({selectedBytes,totalBytes}:{selectedBytes:bigint; totalBytes:bigint}) {
  // Round before converting to Number, even when the directory exceeds the safe integer range.
  return totalBytes===0n ? 0 : Number((selectedBytes*100n + totalBytes/2n) / totalBytes)
}
