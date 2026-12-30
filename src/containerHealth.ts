import type { ContainerRow } from './api'
import type { ContainerFilter } from './containerList'

export const containerHealthFilters = {
  all:'健康不限', healthy:'健康', unhealthy:'不健康', starting:'启动中', none:'无健康检查', unknown:'未知',
}
export type ContainerHealthFilter = keyof typeof containerHealthFilters
type ContainerHealth = Exclude<ContainerHealthFilter,'all'>

export const allContainerFilters:Readonly<{query:string; group:ContainerFilter; health:ContainerHealthFilter}> = {
  query:'',group:'all',health:'all',
}

// Docker's Status is display text. Only a complete health marker on an Up
// line describes health. An exit code or (Paused) is not a health result.
export function containerHealth(status:string):ContainerHealth {
  const text = status.trim().toLowerCase().replace(/\s+/g,' ')
  const up = /^up(?: ([^()]+))?(?: \(([^()]*)\))?$/.exec(text)
  if (up) {
    const [,duration,annotation] = up
    if (duration && /\b(?:health|healthy|unhealthy|starting)\b/.test(duration)) return 'unknown'
    const marker = annotation?.trim()
    if (marker===undefined || marker==='paused') return 'none'
    const value = marker.replace(/^health *: */,'')
    if (value==='healthy' || value==='unhealthy' || value==='starting') return value
    return 'unknown'
  }
  if (/^(?:exited|restarting)(?: \(\d+\))?(?: [^()]+)?$/.test(text) ||
      /^(?:created|dead|removal in progress|removing|paused)$/.test(text)) return 'none'
  return 'unknown'
}

export function containerHealthCounts(rows:readonly ContainerRow[]) {
  const counts = {all:rows.length,healthy:0,unhealthy:0,starting:0,none:0,unknown:0}
  for (const row of rows) counts[containerHealth(row.status)]++
  return counts
}

// Keep containerList's keyword/group matches and default order intact.
export function filterContainerHealth(matches:readonly ContainerRow[], health:ContainerHealthFilter) {
  return health==='all' ? matches : matches.filter(row=>containerHealth(row.status)===health)
}
