import type { Filesystem } from './api'
import type { DiskColumn as ListColumn } from './diskList'

export type DiskColumn = ListColumn | 'totalKib' | 'mountPoint'
export type DiskSort = {column:DiskColumn; descending:boolean}

export function nextDiskSort(current:DiskSort, column:DiskColumn):DiskSort {
  return {column,descending:current.column===column ? !current.descending : column==='usePercent'}
}

function sortValue(row:Filesystem, column:DiskColumn) {
  // A full filesystem can have zero available KiB, but must have a positive total.
  if (!Number.isSafeInteger(row.totalKib) || row.totalKib<=0) return null
  if (column==='mountPoint' || column==='totalKib') return row[column]
  const value = row[column]
  const maximum = column==='usePercent' ? 100 : row.totalKib
  return Number.isSafeInteger(value) && value>=0 && value<=maximum ? value : null
}

export function sortDisks(rows:readonly Filesystem[], {column,descending}:DiskSort) {
  const direction = descending ? -1 : 1
  return [...rows].sort((a,b)=>{
    const left = sortValue(a,column)
    const right = sortValue(b,column)
    // Only reverse the primary key. Ties and invalid rows keep mount order.
    if (left===right) return a.mountPoint<b.mountPoint ? -1 : a.mountPoint>b.mountPoint ? 1 : 0
    if (left===null) return 1
    if (right===null) return -1
    return direction*(left<right ? -1 : 1)
  })
}
