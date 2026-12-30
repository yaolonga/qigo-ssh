import type { WslContainer, WslDistro } from './api'
import type { ContainerFilter } from './containerList'
import { matchingContainers } from './wslDocker'

export function filterWslDistros(rows:readonly WslDistro[], query:string) {
  const needle = query.trim().toLowerCase()
  const matches = rows.filter(row=>row.name.toLowerCase().includes(needle))
  return {total:rows.length,matches}
}

export function filterWslContainers(rows:readonly WslContainer[], query:string, filter:ContainerFilter) {
  const counts = {all:rows.length,running:0,stopped:0,other:0}
  const candidates = rows.filter(row=>{
    // WSL supplies Docker's State directly. Status includes free-form health details.
    const group = row.state==='running' ? 'running' : row.state==='exited' ? 'stopped' : 'other'
    counts[group]++
    return filter==='all' || filter===group
  })
  return {counts,matches:matchingContainers(candidates,query)}
}
