import type { Filesystem } from './api'

export const highUsage = 90
export const diskColumns = {usePercent:'使用率',availableKib:'可用空间'}
export type DiskColumn = keyof typeof diskColumns
export type DiskSort = {column:DiskColumn; descending:boolean}
export const defaultSort:DiskSort = {column:'usePercent',descending:true}

export function nextSort(current:DiskSort, column:DiskColumn):DiskSort {
  return {column,descending:current.column===column ? !current.descending : column==='usePercent'}
}

export function diskList(rows:Filesystem[], query:string, {column,descending}:DiskSort) {
  const needle = query.trim().toLowerCase()
  const counts = {all:rows.length,high:0}
  const matches = rows.filter(row=>{
    if (row.usePercent>=highUsage) counts.high++
    return !needle || row.mountPoint.toLowerCase().includes(needle) || row.source.toLowerCase().includes(needle)
  })
  // Compare exact KiB before formatting. Mount points are unique per snapshot.
  matches.sort((a,b)=>{
    const diff = a[column]-b[column]
    return (descending ? -diff : diff) || (a.mountPoint<b.mountPoint ? -1 : a.mountPoint>b.mountPoint ? 1 : 0)
  })
  return {counts,matches}
}

export function formatCapacity(kib:number) {
  const units = ['KiB','MiB','GiB','TiB','PiB','EiB']
  let i = 0
  while (kib>=1024 && i<units.length-1) {
    kib /= 1024
    i++
  }
  return Number(kib.toFixed(2))+' '+units[i]
}
