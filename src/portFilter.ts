import type { ListeningPort } from './api'
import { portFilters, portList } from './portList'
import { addressScope, portExposure } from './portRisk'

export const protocolLabels = {...portFilters,other:'其他'}
export const scopeLabels = {all:'不限范围',wildcard:'全部地址',loopback:'仅本机',other:'其他'}

export type PortFilters = {
  protocol:keyof typeof protocolLabels
  scope:'all' | ReturnType<typeof addressScope>
  query:string
}
export const allPorts:PortFilters = {protocol:'all',scope:'all',query:''}

// A single control only updates its own field. Resetting never changes the sort.
export function updatePortFilters(current:PortFilters, change:Partial<PortFilters> | null) {
  return change===null ? allPorts : {...current,...change}
}

export function protocolGroup(protocol:string) {
  return protocol==='tcp' || protocol==='udp' ? protocol : 'other'
}

export function portFilterCounts(rows:readonly ListeningPort[]) {
  const protocols = {all:rows.length,tcp:0,udp:0,other:0}
  const scopes = {all:rows.length,wildcard:0,loopback:0,other:0}
  // portExposure only has TCP and UDP buckets. Keep unexpected protocols
  // in the snapshot totals and scope counts without indexing those buckets.
  const known = rows.filter(row=>{
    const group = protocolGroup(row.protocol)
    protocols[group]++
    scopes[addressScope(row.address)]++
    return group!=='other'
  })
  return {protocols,scopes,exposure:portExposure(known)}
}

export function filterPorts(rows:readonly ListeningPort[], {protocol,scope,query}:PortFilters) {
  const candidates = rows.filter(row=>
    (protocol==='all' || protocolGroup(row.protocol)===protocol) &&
    (scope==='all' || addressScope(row.address)===scope))
  // Keep portList's literal search and deterministic endpoint/owner order.
  return portList(candidates,query,'all').matches
}
