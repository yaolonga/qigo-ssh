import type { Filesystem } from './api'
import { filterDisks, type DiskFilter } from './diskFilter'

export const diskGroups = {
  root:'系统根',
  home:'用户家目录',
  data:'数据与服务',
  runtime:'临时与运行时',
  other:'其他',
}
export type DiskGroup = keyof typeof diskGroups
export type DiskGroupFilter = 'all' | DiskGroup

// Match one complete, case-sensitive top-level directory. Never resolve a
// remote path locally or infer a group from the filesystem source.
export function diskGroup(mountPoint:unknown):DiskGroup {
  if (mountPoint==='/') return 'root'
  if (typeof mountPoint!=='string' || !mountPoint.startsWith('/') ||
    /[\s\p{Cc}\p{Bidi_Control}]|\/\/|\/\.{1,2}(?:\/|$)/u.test(mountPoint)) return 'other'
  switch (mountPoint.split('/',2)[1]) {
    case 'home': case 'root': return 'home'
    case 'data': case 'srv': case 'var': case 'opt': case 'mnt': case 'media': return 'data'
    case 'tmp': case 'run': case 'dev': case 'proc': case 'sys': return 'runtime'
    default: return 'other'
  }
}

export function summarizeDiskGroups(rows:readonly Filesystem[]) {
  const empty = () => ({count:0,totalKib:0n})
  const groups = {root:empty(),home:empty(),data:empty(),runtime:empty(),other:empty()}
  for (const row of rows) {
    const group = groups[diskGroup(row.mountPoint)]
    group.count++
    group.totalKib += BigInt(row.totalKib)
  }
  return groups
}

export function filterGroupedDisks(rows:readonly Filesystem[], query:string, filter:DiskFilter, group:DiskGroupFilter) {
  // Keep every usage count global. A missing path can still match by source.
  const searchable = rows.map(row=>typeof row.mountPoint==='string' ? row : {...row,mountPoint:''})
  const {counts,matches} = filterDisks(searchable,query,filter)
  return {counts,matches:group==='all' ? matches : matches.filter(row=>diskGroup(row.mountPoint)===group)}
}
