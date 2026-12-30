import type { Transfer } from './api'

export type TransferFilter = 'all' | Transfer['phase']
export type DirectionFilter = 'all' | Transfer['direction']

export function transferList(rows:readonly Transfer[], query:string, filter:TransferFilter, direction:DirectionFilter) {
  const needle = query.trim().toLowerCase()
  const counts = {all:rows.length,waiting:0,running:0,completed:0,failed:0,cancelled:0}
  let hiddenConflicts = 0
  const matches = rows.filter(row=>{
    const phase = row.conflict ? 'waiting' : row.phase
    counts[phase]++
    const visible = (filter==='all' || phase===filter) && (direction==='all' || row.direction===direction) &&
      (!needle || [row.name,row.destination,row.serverName].some(value=>value.toLowerCase().includes(needle)))
    if (row.conflict && !visible) hiddenConflicts++
    return visible
  })
  return {counts,matches,hiddenConflicts}
}
