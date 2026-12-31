import type { WslContainer, WslDistro } from './api'
import { distroState } from './wslDocker'

export const distroStates = {running:'运行中',stopped:'已停止',unknown:'未知'}
export const dockerStates = ['running','restarting','paused','created','exited','removing','dead','unknown'] as const
type DistroState = keyof typeof distroStates
type DockerState = typeof dockerStates[number]
export type DistroSelection = 'all' | DistroState
export type DockerSelection = 'all' | 'issues' | DockerState

// Match the existing WSL Docker groups exactly. Status is free-form display text.
function dockerState(raw:string):DockerState {
  return dockerStates.find(state=>state===raw) ?? 'unknown'
}

export const dockerIssues:readonly DockerState[] = ['restarting','paused','dead','unknown']

function snapshot<T,C extends {running:number}>(rows:readonly T[], counts:C, issues:T[]) {
  const total = rows.length
  return {total,counts,runningPercent:total ? Math.round(100*counts.running/total) : 0,issues}
}

export function summarizeWslDistros(rows:readonly WslDistro[]) {
  const counts = {running:0,stopped:0,unknown:0}
  const issues:WslDistro[] = []
  for (const row of rows) {
    const state = distroState(row.state)
    counts[state]++
    if (state==='unknown') issues.push(row)
  }
  return snapshot(rows,counts,issues)
}

export function summarizeWslContainers(rows:readonly WslContainer[]) {
  const counts = {running:0,restarting:0,paused:0,created:0,exited:0,removing:0,dead:0,unknown:0}
  const issues:WslContainer[] = []
  for (const row of rows) {
    const state = dockerState(row.state)
    counts[state]++
    if (dockerIssues.includes(state)) issues.push(row)
  }
  return snapshot(rows,counts,issues)
}

// Narrow the existing search/group matches without changing order or log targets.
export function filterDistroState(matches:readonly WslDistro[], selection:DistroSelection) {
  if (selection==='all') return matches
  return matches.filter(row=>distroState(row.state)===selection)
}

export function filterDockerState(matches:readonly WslContainer[], selection:DockerSelection) {
  if (selection==='all') return matches
  return matches.filter(row=>{
    const state = dockerState(row.state)
    return selection==='issues' ? dockerIssues.includes(state) : state===selection
  })
}
