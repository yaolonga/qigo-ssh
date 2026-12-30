import type { ProcessRow } from './api'

export const processFilters = {
  all:'全部状态', running:'运行', sleeping:'睡眠', uninterruptible:'不可中断',
  zombie:'僵尸', stopped:'停止', other:'其他',
}
export type ProcessFilter = keyof typeof processFilters

// Only the first STAT character describes the state. The rest are ps flags.
function processGroup(stat:string):Exclude<ProcessFilter,'all'> {
  switch (stat[0]) {
    case 'R': return 'running'
    case 'S': return 'sleeping'
    case 'D': return 'uninterruptible'
    case 'Z': return 'zombie'
    case 'T':
    case 't': return 'stopped'
    default: return 'other'
  }
}

export function filterProcesses(rows:readonly ProcessRow[], query:string, filter:ProcessFilter) {
  const counts = {all:rows.length,running:0,sleeping:0,uninterruptible:0,zombie:0,stopped:0,other:0}
  const needle = query.trim().toLowerCase()
  const matches = rows.filter(row=>{
    const group = processGroup(row.stat)
    counts[group]++
    if (filter!=='all' && filter!==group) return false
    // Keep processList's search fields without applying its numeric sort.
    return !needle || row.name.toLowerCase().includes(needle) ||
      row.user.toLowerCase().includes(needle) || String(row.pid).includes(needle)
  })
  return {counts,matches}
}
