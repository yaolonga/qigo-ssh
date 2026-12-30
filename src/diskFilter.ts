import type { Filesystem } from './api'
import { highUsage } from './diskList'

const mediumUsage = 70
export const diskFilters = {
  all:'全部使用率',
  high:`高 ≥${highUsage}%`,
  medium:`中 ${mediumUsage}–${highUsage-1}%`,
  low:`低 <${mediumUsage}%`,
  unknown:'未知',
}
export type DiskFilter = keyof typeof diskFilters

// Use df's integer Capacity directly, including on filesystems with reserved space.
export function diskUsage(value:unknown):Exclude<DiskFilter,'all'> {
  if (typeof value!=='number' || !Number.isInteger(value) || value<0 || value>100) return 'unknown'
  if (value>=highUsage) return 'high'
  return value>=mediumUsage ? 'medium' : 'low'
}

export function filterDisks(rows:readonly Filesystem[], query:string, filter:DiskFilter) {
  const counts = {all:rows.length,high:0,medium:0,low:0,unknown:0}
  const needle = query.trim().toLowerCase()
  const matches = rows.filter(row=>{
    const usage = diskUsage(row.usePercent)
    counts[usage]++
    if (filter!=='all' && filter!==usage) return false
    // Keep diskList's literal search and leave ordering to sortDisks.
    return !needle || row.mountPoint.toLowerCase().includes(needle) || row.source.toLowerCase().includes(needle)
  })
  return {counts,matches}
}
