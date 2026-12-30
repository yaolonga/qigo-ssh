import type { NetworkInterface } from './api'

/** Address presence filters for the complete interface snapshot. */
export const interfaceAddressFilters = {
  all: '全部',
  ipv4: '有 IPv4',
  ipv6: '有 IPv6',
  dual: '双栈',
  none: '无地址',
} as const

export type InterfaceAddressFilter = keyof typeof interfaceAddressFilters
export type InterfaceFilterDimension = 'query' | 'onlyUp' | 'address'

export type InterfaceFilters = {
  query: string
  onlyUp: boolean
  address: InterfaceAddressFilter
}

export const allInterfaceFilters: InterfaceFilters = {
  query: '',
  onlyUp: false,
  address: 'all',
}

export type InterfaceFilterCounts = {
  all: number
  up: number
  ipv4: number
  ipv6: number
  dual: number
  none: number
}

export type InterfaceFilterResult = {
  counts: InterfaceFilterCounts
  matches: NetworkInterface[]
}

function hasIpv4(row: NetworkInterface) {
  return row.ipv4.length > 0
}

function hasIpv6(row: NetworkInterface) {
  return row.ipv6.length > 0
}

/** Return the address-presence bucket using only the source address fields. */
export function interfaceAddressFilter(row: NetworkInterface): Exclude<InterfaceAddressFilter, 'all'> {
  const ipv4 = hasIpv4(row)
  const ipv6 = hasIpv6(row)
  if (ipv4 && ipv6) return 'dual'
  if (ipv4) return 'ipv4'
  if (ipv6) return 'ipv6'
  return 'none'
}

function matchesAddressFilter(row: NetworkInterface, filter: InterfaceAddressFilter) {
  if (filter === 'all') return true
  const ipv4 = hasIpv4(row)
  const ipv6 = hasIpv6(row)
  if (filter === 'ipv4') return ipv4
  if (filter === 'ipv6') return ipv6
  if (filter === 'dual') return ipv4 && ipv6
  return !ipv4 && !ipv6
}

/** Count address buckets and UP flags before applying any local filters. */
export function interfaceFilterCounts(rows: readonly NetworkInterface[]): InterfaceFilterCounts {
  const counts: InterfaceFilterCounts = {all:rows.length,up:0,ipv4:0,ipv6:0,dual:0,none:0}
  for (const row of rows) {
    if (row.up) counts.up++
    const ipv4 = hasIpv4(row)
    const ipv6 = hasIpv6(row)
    if (ipv4) counts.ipv4++
    if (ipv6) counts.ipv6++
    if (ipv4 && ipv6) counts.dual++
    if (!ipv4 && !ipv6) counts.none++
  }
  return counts
}

function normalizeFilters(queryOrFilters: string | InterfaceFilters, address: InterfaceAddressFilter,
  onlyUp: boolean): InterfaceFilters {
  if (typeof queryOrFilters === 'string') {
    return {query:queryOrFilters, address, onlyUp}
  }
  return {
    query: typeof queryOrFilters.query === 'string' ? queryOrFilters.query : '',
    address: Object.hasOwn(interfaceAddressFilters,queryOrFilters.address)
      ? queryOrFilters.address : 'all',
    onlyUp: queryOrFilters.onlyUp === true,
  }
}

/**
 * Apply keyword, administrative UP and address-presence filters as an
 * intersection. Counts always describe the unfiltered snapshot.
 */
export function filterInterfaces(rows: readonly NetworkInterface[], filters?: InterfaceFilters): InterfaceFilterResult
export function filterInterfaces(rows: readonly NetworkInterface[], query?: string,
  address?: InterfaceAddressFilter, onlyUp?: boolean): InterfaceFilterResult
export function filterInterfaces(rows: readonly NetworkInterface[], queryOrFilters: string | InterfaceFilters = '',
  address: InterfaceAddressFilter = 'all', onlyUp = false): InterfaceFilterResult {
  const filters = normalizeFilters(queryOrFilters,address,onlyUp)
  const counts = interfaceFilterCounts(rows)
  const needle = filters.query.trim().toLowerCase()
  const matches = rows.filter(row=>{
    if (filters.onlyUp && !row.up) return false
    if (!matchesAddressFilter(row,filters.address)) return false
    if (!needle) return true
    return [row.name,row.mac ?? '',...row.ipv4,...row.ipv6]
      .some(value=>value.toLowerCase().includes(needle))
  })
  return {counts,matches}
}

/** Clear one dimension while preserving the other active filters. */
export function clearInterfaceFilters(filters: InterfaceFilters,
  dimension?: InterfaceFilterDimension | null): InterfaceFilters {
  if (!dimension) return {...allInterfaceFilters}
  if (dimension === 'query') return {...filters,query:''}
  if (dimension === 'onlyUp') return {...filters,onlyUp:false}
  return {...filters,address:'all'}
}

/** Update one or more dimensions, or clear all when passed null. */
export function updateInterfaceFilters(current: InterfaceFilters,
  change: Partial<InterfaceFilters> | null): InterfaceFilters {
  return change === null ? clearInterfaceFilters(current) : {...current,...change}
}

export const filterInterfaceRows = filterInterfaces
export const interfaceCounts = interfaceFilterCounts
export const addressFilterLabels = interfaceAddressFilters
