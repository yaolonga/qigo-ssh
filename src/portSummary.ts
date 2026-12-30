import type { ListeningPort } from './api'
import { allPorts, filterPorts, protocolGroup, type PortFilters } from './portFilter'
import { addressScope } from './portRisk'

export const familyLabels = {ipv4:'IPv4',ipv6:'IPv6',unknown:'未知'}
export const bindingLabels = {wildcard:'全部地址',loopback:'仅回环',specific:'指定地址',unknown:'地址未知'}
export const bandLabels = {system:'系统',registered:'注册',dynamic:'动态',invalid:'异常'}
export const bandRanges = {system:'1–1023',registered:'1024–49151',dynamic:'49152–65535',invalid:'无效端口号'}

type Family = keyof typeof familyLabels
type Binding = keyof typeof bindingLabels
type Band = keyof typeof bandLabels
export type PortSummaryFilters = Omit<PortFilters,'scope'> & {
  scope:PortFilters['scope'] | Binding
  family:'all' | Family
  band:'all' | Band
}
export const allPortSummaryFilters:PortSummaryFilters = {...allPorts,family:'all',band:'all'}

export function portBand(port:number):Band {
  if (!Number.isInteger(port) || port<1 || port>65535) return 'invalid'
  return port<1024 ? 'system' : port<49152 ? 'registered' : 'dynamic'
}

// ss does not give a family for '*'. A mapped IPv4 literal is still IPv6.
export function portFamily(address:string):Family {
  const host = address.replace(/%[\w.@-]{1,15}(?=\]?$)/,'')
  if (!host.includes(':')) {
    const octets = host.split('.')
    return octets.length===4 && octets.every(n=>/^(0|[1-9]\d{0,2})$/.test(n) && Number(n)<=255)
      ? 'ipv4' : 'unknown'
  }
  const ip = host.startsWith('[') && host.endsWith(']') ? host.slice(1,-1) : host
  if (/[^a-f\d:.]/i.test(ip)) return 'unknown'
  // Validate the numeric literal locally, including compressed/expanded forms.
  return URL.canParse('http://['+ip+']/') ? 'ipv6' : 'unknown'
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
  const numbers = new Set<number>()
  // Each bucket counts sockets, even for identical endpoints. Only the
  // distinct port-number total collapses protocols, addresses and owners.
  for (const {protocol,address,port} of rows) {
    const group = protocolGroup(protocol)
    const family = portFamily(address)
    const binding = bindingOf(address,family)
    for (const bucket of [protocols,families[family],bindings[binding]]) {
      bucket.all++
      bucket[group]++
    }
    const band = portBand(port)
    bands[band]++
    if (band!=='invalid') numbers.add(port)
  }
  return {protocols,families,bindings,bands,distinctPorts:numbers.size}
}

export function filterSummaryPorts(rows:readonly ListeningPort[], filters:PortSummaryFilters) {
  const {protocol,scope,query,family,band} = filters
  // Keep the existing catch-all 'other' option as well as its two subgroups.
  const detailed = scope==='specific' || scope==='unknown'
  if (!detailed && family==='all' && band==='all') return filterPorts(rows,{protocol,scope,query})
  // Exclude non-matches before portList sorts. A discarded NaN port must
  // never compare equal to two different numbers in the selected band.
  const candidates = rows.filter(row=>{
    if (band!=='all' && portBand(row.port)!==band) return false
    if (!detailed && family==='all') return true
    const version = portFamily(row.address)
    return (family==='all' || family===version) && (!detailed || bindingOf(row.address,version)===scope)
  })
  return filterPorts(candidates,{protocol,scope:detailed?'all':scope,query})
}
