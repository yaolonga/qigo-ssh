import type { Filesystem } from './api'
import { diskUsage, type DiskFilter } from './diskFilter'
import { filterGroupedDisks, summarizeDiskGroups, type DiskGroupFilter } from './diskGroup'
import { sortDisks, type DiskSort } from './diskSort'

export const diskCapacities = [['总容量','totalKib'],['已用','usedKib'],['可用','availableKib']] as const
type Capacity = typeof diskCapacities[number][1]

export function validDiskCapacity(row:Filesystem, key:Capacity) {
  const total = row.totalKib
  const value = row[key]
  return Number.isSafeInteger(total) && total>0 && Number.isSafeInteger(value) && value>=0 && value<=total
}

// The list and CSV share this order. Never filter or truncate the summary.
export function matchingDisks(rows:readonly Filesystem[], query:string, usage:DiskFilter, group:DiskGroupFilter, sort:DiskSort) {
  const {matches} = filterGroupedDisks(rows,query,usage,group)
  return sortDisks(matches,sort)
}

// Always pass the complete snapshot. Each mount counts, even for repeated sources.
export function summarizeDisks(rows:readonly Filesystem[]) {
  const counts = {all:rows.length,low:0,medium:0,high:0,unknown:0}
  const totals = {totalKib:0n,usedKib:0n,availableKib:0n}
  const skipped = {totalKib:0,usedKib:0,availableKib:0}
  const usage:Filesystem[] = []
  const available:Filesystem[] = []
  for (const row of rows) {
    // df reports integer percentages: low <70, medium 70–89, high >=90.
    const level = diskUsage(row.usePercent)
    counts[level]++
    // Reserved blocks and independent KiB rounding rule out subtraction.
    for (const [,key] of diskCapacities) {
      if (validDiskCapacity(row,key)) totals[key] += BigInt(row[key])
      else skipped[key]++
    }
    if (!validDiskCapacity(row,'totalKib')) continue
    const mount = typeof row.mountPoint==='string' ? row : {...row,mountPoint:''}
    if (level!=='unknown') usage.push(mount)
    if (validDiskCapacity(row,'availableKib')) available.push(mount)
  }

  // diskGroup converts every total to BigInt. Preserve group counts for bad
  // totals without passing them to BigInt or rewriting the list/CSV values.
  const groups = summarizeDiskGroups(skipped.totalKib
    ? rows.map(row=>validDiskCapacity(row,'totalKib') ? row : {...row,totalKib:0})
    : rows)
  return {
    counts,totals,skipped,groups,
    highestUsage:sortDisks(usage,{column:'usePercent',descending:true}).slice(0,3),
    leastAvailable:sortDisks(available,{column:'availableKib',descending:false}).slice(0,3),
  }
}
