import type { ListeningPort } from './api'
import { allPorts, filterPorts, protocolGroup, type PortFilters } from './portFilter'
import { addressScope } from './portRisk'

export const familyLabels = {ipv4:'IPv4',ipv6:'IPv6',unknown:'未知'}
export const bindingLabels = {wildcard:'全部地址',loopback:'仅回环',specific:'指定地址',unknown:'地址未知'}
export const riskLabels = {high:'高',medium:'中',low:'低',unknown:'未知'}
export const bandLabels = {system:'系统',registered:'注册',dynamic:'动态',invalid:'异常'}
export const bandRanges = {system:'1–1023',registered:'1024–49151',dynamic:'49152–65535',invalid:'无效端口号'}

type Family = keyof typeof familyLabels
type Binding = keyof typeof bindingLabels
type Band = keyof typeof bandLabels
type Risk = keyof typeof riskLabels
// Grade only the binding scope. Service hints and process visibility do not
// tell us whether a listener is reachable from outside the host.
const riskByBinding:Record<Binding,Risk> = {
  wildcard:'high',specific:'medium',loopback:'low',unknown:'unknown',
}
export type PortSummaryFilters = Omit<PortFilters,'scope'> & {
  scope:PortFilters['scope'] | Binding
  family:'all' | Family
  band:'all' | Band
  risk:'all' | Risk
  conflictsOnly:boolean
}
export const allPortSummaryFilters:PortSummaryFilters = {
  ...allPorts,family:'all',band:'all',risk:'all',conflictsOnly:false,
}

export function portBand(port:number):Band {
  if (!Number.isInteger(port) || port<1 || port>65535) return 'invalid'
  return port<1024 ? 'system' : port<49152 ? 'registered' : 'dynamic'
}

// Keep interface constraints in the binding key even though addressScope
// ignores them. ss may print the same interface inside or outside brackets.
const interfaceSuffix = /%[\w.@-]{1,15}(?=\]?$)/
const unknownAddress = {family:'unknown',key:''} as const

function parseAddress(address:string):{family:Family; key:string} {
  const host = address.replace(interfaceSuffix,'')
  // '*' is a valid binding even when ss omits the IP family.
  if (host==='*') return {family:'unknown',key:address}
  if (!host.includes(':')) {
    const octets = host.split('.')
    return octets.length===4 && octets.every(n=>/^(0|[1-9]\d{0,2})$/.test(n) && Number(n)<=255)
      ? {family:'ipv4',key:address} : unknownAddress
  }
  const ip = host.startsWith('[') && host.endsWith(']') ? host.slice(1,-1) : host
  if (/[^a-f\d:.]/i.test(ip)) return unknownAddress
  try {
    const normalized = new URL('http://['+ip+']/').hostname
    return {family:'ipv6',key:normalized+(address.match(interfaceSuffix)?.[0] ?? '')}
  } catch { return unknownAddress }
}

export function portFamily(address:string):Family {
  return parseAddress(address).family
}

function bindingOf(address:string, family:Family):Binding {
  const scope = addressScope(address)
  if (scope!=='other') return scope
  return family==='unknown' ? 'unknown' : 'specific'
}

const counts = () => ({all:0,tcp:0,udp:0,other:0})

export function summarizePorts(rows:readonly ListeningPort[]) {
  const protocols = counts()
  const families = {ipv4:counts(),ipv6:counts(),unknown:counts()}
  const bindings = {wildcard:counts(),loopback:counts(),specific:counts(),unknown:counts()}
  const bands = {system:0,registered:0,dynamic:0,invalid:0}
  const risks = {high:0,medium:0,low:0,unknown:0}
  const numbers = new Set<number>()
  const listeners = new Map<string,{addresses:Set<string>; rows:ListeningPort[]}>()
  for (const row of rows) {
    const {protocol,address,port} = row
    const group = protocolGroup(protocol)
    const {family,key} = parseAddress(address)
    const binding = bindingOf(address,family)
    for (const bucket of [protocols,families[family],bindings[binding]]) {
      bucket.all++
      bucket[group]++
    }
    risks[riskByBinding[binding]]++
    const band = portBand(port)
    bands[band]++
    if (band==='invalid') continue
    numbers.add(port)
    if (group==='other' || !key) continue
    const endpoint = protocol+':'+port
    let listener = listeners.get(endpoint)
    if (!listener) {
      listener = {addresses:new Set(),rows:[]}
      listeners.set(endpoint,listener)
    }
    listener.addresses.add(key)
    listener.rows.push(row)
  }
  // Index every participating socket before any filters hide its peers.
  const conflicts = new Map<ListeningPort,number>()
  let conflictGroups = 0
  for (const {addresses,rows:sockets} of listeners.values()) {
    if (addresses.size<2) continue
    conflictGroups++
    for (const row of sockets) conflicts.set(row,addresses.size)
  }
  return {protocols,families,bindings,bands,distinctPorts:numbers.size,risks,conflictGroups,conflicts}
}

export function filterSummaryPorts(rows:readonly ListeningPort[], filters:PortSummaryFilters,
  conflicts?:ReadonlyMap<ListeningPort,number>) {
  const {protocol,scope,query,family,band,risk='all',conflictsOnly} = filters
  const multi = conflictsOnly ? conflicts ?? summarizePorts(rows).conflicts : null
  // Keep the existing catch-all 'other' option as well as its two subgroups.
  const detailed = scope==='specific' || scope==='unknown'
  const checkBinding = detailed || risk!=='all'
  if (!multi && !checkBinding && family==='all' && band==='all') return filterPorts(rows,{protocol,scope,query})
  // Exclude non-matches before portList sorts. A discarded NaN port must
  // never compare equal to two different numbers in the selected band.
  const candidates = rows.filter(row=>{
    if (multi && !multi.has(row)) return false
    if (band!=='all' && portBand(row.port)!==band) return false
    if (!checkBinding && family==='all') return true
    const version = portFamily(row.address)
    if (family!=='all' && family!==version) return false
    if (!checkBinding) return true
    const binding = bindingOf(row.address,version)
    return (!detailed || binding===scope) && (risk==='all' || riskByBinding[binding]===risk)
  })
  return filterPorts(candidates,{protocol,scope:detailed?'all':scope,query})
}
