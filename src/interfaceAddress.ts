import type { NetworkInterface } from './api'

export const addressClasses = {
  ipv4Private:'IPv4 私网',
  ipv4Public:'IPv4 公网',
  ipv4Loopback:'IPv4 回环',
  ipv4LinkLocal:'IPv4 链路本地',
  ipv6Global:'IPv6 全局',
  ipv6Ula:'IPv6 ULA',
  ipv6Loopback:'IPv6 回环',
  ipv6LinkLocal:'IPv6 链路本地',
  special:'其他特殊地址',
  invalid:'无效地址',
} as const
export type AddressClass = keyof typeof addressClasses
export type AddressClassFilter = 'all' | AddressClass | 'onlyLoopback'
export const addressClassKeys = Object.keys(addressClasses) as AddressClass[]

function classifyIpv4(host:string):AddressClass {
  const parts = host.split('.')
  if (parts.length!==4 || parts.some(part=>!/^(0|[1-9]\d{0,2})$/.test(part) || Number(part)>255)) {
    return 'invalid'
  }
  const [a,b] = parts.map(Number)
  if (a===127) return 'ipv4Loopback'
  if (a===169 && b===254) return 'ipv4LinkLocal'
  if (a===10 || (a===172 && b>=16 && b<=31) || (a===192 && b===168)) return 'ipv4Private'
  if (a===0 || a>=224 || (a===100 && b>=64 && b<=127)) return 'special'
  return 'ipv4Public'
}

function classifyIpv6(host:string):AddressClass {
  // Only pass literal characters to the local URL parser. It validates ::,
  // expands embedded IPv4 tails and canonicalizes the loopback spelling.
  if (/[^a-f\d:.]/i.test(host)) return 'invalid'
  let ip:string
  try {
    ip = new URL('http://['+host+']/').hostname.slice(1,-1)
  } catch { return 'invalid' }
  if (ip==='::1') return 'ipv6Loopback'
  const first = parseInt(ip.split(':',1)[0] || '0',16)
  if ((first & 0xfe00)===0xfc00) return 'ipv6Ula'
  if ((first & 0xffc0)===0xfe80) return 'ipv6LinkLocal'
  if ((first & 0xe000)===0x2000) return 'ipv6Global'
  return 'special'
}

// The snapshot carries host/prefix. The prefix is validated but never masks
// the host, even for /0. Bare literals are also accepted.
export function classifyInterfaceAddress(value:unknown, family?:'ipv4'|'ipv6'):AddressClass {
  if (typeof value!=='string' || value.length>49) return 'invalid'
  const [host,prefix,extra] = value.split('/')
  const v6 = host.includes(':')
  if (extra!==undefined || (family && family!==(v6?'ipv6':'ipv4'))) return 'invalid'
  if (prefix!==undefined && (!/^(0|[1-9]\d{0,2})$/.test(prefix) || Number(prefix)>(v6?128:32))) {
    return 'invalid'
  }
  return v6 ? classifyIpv6(host) : classifyIpv4(host)
}

function emptyCounts():Record<AddressClass,number> {
  return {
    ipv4Private:0,ipv4Public:0,ipv4Loopback:0,ipv4LinkLocal:0,
    ipv6Global:0,ipv6Ula:0,ipv6Loopback:0,ipv6LinkLocal:0,special:0,invalid:0,
  }
}

export function interfaceAddressSummary(row:NetworkInterface) {
  const counts = emptyCounts()
  for (const family of ['ipv4','ipv6'] as const) {
    for (const ip of row[family]) counts[classifyInterfaceAddress(ip,family)]++
  }
  const total = row.ipv4.length+row.ipv6.length
  const onlyLoopback = total>0 && counts.ipv4Loopback+counts.ipv6Loopback===total
  return {counts,onlyLoopback}
}

// Classify once per snapshot. Existing filters preserve row identity and
// may match a different address on the same interface.
export function summarizeInterfaceAddresses(rows:readonly NetworkInterface[]) {
  const entries = emptyCounts()
  const interfaces = {...emptyCounts(),onlyLoopback:0}
  const byRow = new Map<NetworkInterface,ReturnType<typeof interfaceAddressSummary>>()
  for (const row of rows) {
    const summary = interfaceAddressSummary(row)
    byRow.set(row,summary)
    if (summary.onlyLoopback) interfaces.onlyLoopback++
    for (const key of addressClassKeys) {
      entries[key] += summary.counts[key]
      if (summary.counts[key]) interfaces[key]++
    }
  }
  return {entries,interfaces,byRow}
}

export function filterInterfaceAddresses(rows:readonly NetworkInterface[], filter:AddressClassFilter,
  summary:ReturnType<typeof summarizeInterfaceAddresses>) {
  if (filter==='all') return rows
  return rows.filter(row=>{
    const item = summary.byRow.get(row)
    return item && (filter==='onlyLoopback' ? item.onlyLoopback : item.counts[filter]>0)
  })
}
