import type { ForwardRule, ForwardStatus } from './api'

export type ForwardFilters = {
  query:string
  type:'all' | ForwardRule['type']
  phase:'all' | ForwardStatus['phase']
}

export const allForwards:ForwardFilters = {query:'',type:'all',phase:'all'}

function matchesEndpoint(host:string, port:number, needle:string) {
  const address = host.toLowerCase()
  return (address + ':' + port).includes(needle) ||
    (address.includes(':') && ('[' + address + ']:' + port).includes(needle))
}

function matchesQuery(rule:ForwardRule, needle:string) {
  if (rule.name.toLowerCase().includes(needle) || matchesEndpoint(rule.localHost,rule.localPort,needle)) return true
  if (rule.localHost==='localhost' && matchesEndpoint('127.0.0.1',rule.localPort,needle)) return true
  if (rule.type==='local') return matchesEndpoint(rule.targetHost,rule.targetPort,needle)
  if (rule.type==='remote') return matchesEndpoint('127.0.0.1',rule.remotePort,needle)
  return false
}

export function filterForwards(rules:readonly ForwardRule[], statuses:ReadonlyMap<string,ForwardStatus> | undefined,
  {query,type,phase}:ForwardFilters) {
  const needle = query.trim().toLowerCase()
  return rules.filter(rule=>{
    if (type!=='all' && rule.type!==type) return false
    // A missing entry means stopped only when the status snapshot is available.
    if (phase!=='all' && (!statuses || (statuses.get(rule.id)?.phase ?? 'stopped')!==phase)) return false
    return !needle || matchesQuery(rule,needle)
  })
}

export function forwardJson(rules:readonly ForwardRule[]) {
  // Project each variant explicitly. Never spread a source rule or serialize a status/profile.
  const rows = rules.map(rule=>{
    const {id,profileId,name,type,localHost,localPort} = rule
    const base = {id,profileId,name,type,localHost,localPort}
    if (type==='local') return {...base,targetHost:rule.targetHost,targetPort:rule.targetPort}
    if (type==='remote') return {...base,remotePort:rule.remotePort}
    return base
  })
  // Reject nested data even if a previously scalar field changes shape.
  if (rows.some(row=>Object.values(row).some(value=>typeof value!=='string' && typeof value!=='number'))) {
    throw Error('转发规则含有无法导出的字段')
  }
  return JSON.stringify(rows,null,2)
}

export function forwardFileName(now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `harbor-forwards-${date}.json`
}
