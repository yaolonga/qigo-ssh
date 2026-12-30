import type { ForwardRule, ForwardStatus } from './api'
import { forwarding, listenAddr, loopbackHosts, validateForward } from './forward'
import { allForwards, filterForwards, type ForwardFilters } from './forwardList'
import { sortForwards, type ForwardSort } from './forwardSort'
import { addressScope } from './portRisk'

export const forwardRiskLabels = {
  all:'全部风险', conflict:'冲突', invalid:'异常', attention:'需注意', loopback:'仅回环',
}
export type ForwardRiskFilter = keyof typeof forwardRiskLabels
type Assessment = {level:Exclude<ForwardRiskFilter,'all'>; reason:string}
type Statuses = ReadonlyMap<string,ForwardStatus>
export const allForwardFilters:ForwardFilters & {risk:ForwardRiskFilter} = {...allForwards,risk:'all'}

const validPort = (port:number)=>Number.isInteger(port) && port>=1 && port<=65535
const hasHost = (host:string)=>typeof host==='string' && !!host.trim()

// Only the current profile's server listeners share a namespace. Local and
// dynamic listeners share the same machine, even across profiles.
function listenerKey(rule:ForwardRule, profileId:string) {
  if (rule.type==='remote') {
    if (rule.profileId===profileId && validPort(rule.remotePort)) return 'remote:'+rule.remotePort
  } else if ((rule.type==='local' || rule.type==='dynamic') && hasHost(rule.localHost) && validPort(rule.localPort)) {
    return 'local:'+listenAddr(rule)
  }
}

function assess(rule:ForwardRule, duplicate:boolean):Assessment {
  if (rule.type!=='local' && rule.type!=='dynamic' && rule.type!=='remote')
    return {level:'invalid',reason:'未知转发类型'}
  if (typeof rule.name!=='string') return {level:'invalid',reason:'规则名称异常'}
  if (!validPort(rule.localPort))
    return {level:'invalid',reason:rule.type==='remote' ? '本机目标端口异常' : '本地监听端口异常'}
  if (!hasHost(rule.localHost))
    return {level:'invalid',reason:rule.type==='remote' ? '缺少本机目标主机' : '缺少本地监听地址'}
  if (rule.type==='remote' && !validPort(rule.remotePort)) return {level:'invalid',reason:'服务器监听端口异常'}
  if (rule.type==='local') {
    if (!hasHost(rule.targetHost)) return {level:'invalid',reason:'缺少目标主机'}
    if (!validPort(rule.targetPort)) return {level:'invalid',reason:'目标端口异常'}
  }
  if (duplicate) return {level:'conflict',reason:rule.type==='remote'
    ? '此连接的服务器监听端口重复' : '本地监听地址和端口重复'}
  if (rule.type!=='remote' && !loopbackHosts.includes(rule.localHost)) {
    return {level:'attention',reason:addressScope(rule.localHost.trim())==='wildcard'
      ? '监听全部地址' : '监听地址不在允许的回环地址中'}
  }
  // Reuse the editor's host/name checks. Duplicates were indexed once above.
  try { validateForward(rule,[]) }
  catch (error) {
    return {level:'invalid',reason:error instanceof Error ? error.message : '规则字段异常'}
  }
  return {level:'loopback',reason:''}
}

// Keep malformed fields out of string operations without changing the source
// rule used for actions and JSON (including the exporter's rejection checks).
function searchFields(rule:ForwardRule):ForwardRule {
  const text = (value:string)=>typeof value==='string' ? value : ''
  const port = (value:number)=>typeof value==='number' ? value : NaN
  const {id,profileId,type,name,localHost,localPort} = rule
  const base = {id,profileId,name:text(name),localHost:text(localHost),localPort:port(localPort)}
  if (type==='local') return {...base,type,targetHost:text(rule.targetHost),targetPort:port(rule.targetPort)}
  if (type==='remote') return {...base,type,remotePort:port(rule.remotePort)}
  return {...base,type}
}

export function forwardHealth(rules:readonly ForwardRule[] | undefined, statuses:Statuses, profileId:string) {
  const current = new Map<string,ForwardRule>()
  const others = new Map<string,ForwardRule>()
  function merge(rule:ForwardRule) {
    const group = rule.profileId===profileId ? current : others
    group.set(rule.id,rule)
  }
  for (const rule of rules ?? []) merge(rule)
  for (const status of statuses.values()) if (forwarding(status)) merge(status.rule)

  const listeners = new Map<string,number>()
  for (const group of [current,others]) {
    for (const rule of group.values()) {
      if (group===others && current.has(rule.id)) continue
      const key = listenerKey(rule,profileId)
      if (key) listeners.set(key,(listeners.get(key) ?? 0)+1)
    }
  }
  const counts = {all:current.size,conflict:0,invalid:0,attention:0,loopback:0}
  const byId = new Map<string,Assessment>()
  const searchRows:ForwardRule[] = []
  for (const rule of current.values()) {
    const key = listenerKey(rule,profileId)
    const result = assess(rule,!!key && (listeners.get(key) ?? 0)>1)
    counts[result.level]++
    byId.set(rule.id,result)
    searchRows.push(result.level==='invalid' ? searchFields(rule) : rule)
  }
  return {counts,byId,searchRows,current}
}

export function filterForwardHealth(health:ReturnType<typeof forwardHealth>, statuses:Statuses | undefined,
  filters=allForwardFilters, sort:ForwardSort=null) {
  const {risk} = filters
  const filtered = filterForwards(health.searchRows,statuses,filters)
  const matches = risk==='all' || typeof risk!=='string' || !Object.hasOwn(forwardRiskLabels,risk)
    ? filtered : filtered.filter(rule=>health.byId.get(rule.id)?.level===risk)
  return sortForwards(matches,statuses,sort).map(rule=>health.current.get(rule.id)!)
}
