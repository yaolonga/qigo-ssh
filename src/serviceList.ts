import type { Service } from './api'

export const serviceFilters = {
  all:'全部状态', running:'运行中', failed:'失败', stopped:'已停止', other:'其他',
}
export type ServiceFilter = keyof typeof serviceFilters

// An active oneshot unit may have already exited. Keep it separate from
// running processes and from inactive units.
export function serviceState(unit:Service) {
  if (unit.active==='active' && unit.sub==='running') return 'running'
  if (unit.active==='failed') return 'failed'
  if (unit.active==='inactive') return 'stopped'
  return 'other'
}

export function serviceList(units:Service[], query:string, filter:ServiceFilter) {
  const needle = query.trim().toLowerCase()
  const counts = {all:units.length,running:0,failed:0,stopped:0,other:0}
  const matches = units.filter(unit=>{
    const state = serviceState(unit)
    counts[state]++
    return (filter==='all' || state===filter) &&
      (!needle || unit.name.toLowerCase().includes(needle) || unit.description.toLowerCase().includes(needle))
  })
  return {counts,matches}
}
