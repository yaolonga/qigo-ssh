import type { NetworkInterface } from './api'
import {
  filterInterfaceAddresses, summarizeInterfaceAddresses, type AddressClassFilter,
} from './interfaceAddress'
import { interfaceSummary } from './interfaceExport'
import { filterInterfaces, interfaceFilterCounts, type InterfaceAddressFilter } from './interfaceFilter'

export const addressGroups = {
  loopback:{label:'回环',v4:'ipv4Loopback',v6:'ipv6Loopback'},
  linkLocal:{label:'链路本地',v4:'ipv4LinkLocal',v6:'ipv6LinkLocal'},
  private:{label:'私有',v4:'ipv4Private',v6:'ipv6Ula'},
  public:{label:'公网',v4:'ipv4Public',v6:'ipv6Global'},
} as const
type AddressGroup = keyof typeof addressGroups
export const addressGroupKeys = Object.keys(addressGroups) as AddressGroup[]

export type InterfaceSummaryFilters = {
  query:string
  state:'all'|'up'|'nonUp'
  noMac:boolean
  address:InterfaceAddressFilter
  addressClass:AddressClassFilter | AddressGroup
}
export const allSummaryFilters:InterfaceSummaryFilters = {
  query:'',state:'all',noMac:false,address:'all',addressClass:'all',
}

// Keep malformed entries in their original family and position. A blank
// string still counts as invalid and is safe for search, React and CSV.
function safeAddresses(values:unknown):string[] {
  if (!Array.isArray(values)) return []
  for (const value of values) {
    if (typeof value!=='string') return Array.from(values,ip=>typeof ip==='string' ? ip : '')
  }
  return values
}

function safeRow(row:NetworkInterface) {
  const ipv4 = safeAddresses(row.ipv4)
  const ipv6 = safeAddresses(row.ipv6)
  const mac = typeof row.mac==='string' && row.mac.trim() ? row.mac : null
  return ipv4===row.ipv4 && ipv6===row.ipv6 && mac===row.mac ? row : {...row,ipv4,ipv6,mac}
}

export function summarizeInterfaces(snapshot:readonly NetworkInterface[]) {
  const rows = snapshot.map(safeRow)
  const totals = interfaceSummary(rows)
  const counts = {...interfaceFilterCounts(rows),nonUp:totals.all-totals.up,noMac:0}
  const classes = summarizeInterfaceAddresses(rows)
  const groups = {loopback:0,linkLocal:0,private:0,public:0}
  const entries = {...classes.entries,...groups}
  const interfaces = {...classes.interfaces,...groups}
  for (const row of rows) {
    if (row.mac===null) counts.noMac++
    const item = classes.byRow.get(row)!
    for (const group of addressGroupKeys) {
      const {v4,v6} = addressGroups[group]
      const n = item.counts[v4]+item.counts[v6]
      entries[group] += n
      // A dual-stack interface contributes at most once to each group.
      if (n) interfaces[group]++
    }
  }
  return {rows,totals,counts,classes:{entries,interfaces,byRow:classes.byRow}}
}

function isGroup(key:InterfaceSummaryFilters['addressClass']):key is AddressGroup {
  return Object.hasOwn(addressGroups,key)
}

export function filterSummaryInterfaces(summary:ReturnType<typeof summarizeInterfaces>, filters:InterfaceSummaryFilters) {
  const {rows,classes} = summary
  const {query,address,state,noMac,addressClass} = filters
  const {matches} = filterInterfaces(rows,{query,address,onlyUp:state==='up'})
  const selected = noMac || state==='nonUp'
    ? matches.filter(row=>(!noMac || row.mac===null) && (state!=='nonUp' || !row.up))
    : matches
  if (!isGroup(addressClass)) return filterInterfaceAddresses(selected,addressClass,classes)
  const {v4,v6} = addressGroups[addressClass]
  return selected.filter(row=>{
    const {counts} = classes.byRow.get(row)!
    return counts[v4]>0 || counts[v6]>0
  })
}
