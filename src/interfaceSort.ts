import type { NetworkInterface } from './api'

export const interfaceColumns = {name:'名称',state:'链路状态',addresses:'地址数'}
export type InterfaceColumn = keyof typeof interfaceColumns
export type InterfaceSort = {column:InterfaceColumn; descending:boolean} | null

export function nextInterfaceSort(current:InterfaceSort, column:InterfaceColumn) {
  return {column,descending:current?.column===column && !current.descending}
}

// Match the administrative UP flag used by the summary and CSV, even without carrier.
export function filterUpInterfaces(rows:readonly NetworkInterface[], onlyUp:boolean) {
  return onlyUp ? rows.filter(row=>row.up) : rows
}

// UNKNOWN and unrecognized link states stay last in either direction.
const linkStates = ['UP','DOWN','NOTPRESENT','LOWERLAYERDOWN','TESTING','DORMANT']

function sortValue(row:NetworkInterface, column:'state'|'addresses') {
  if (column==='addresses') return row.ipv4.length+row.ipv6.length
  const rank = linkStates.indexOf(row.operState)
  return rank<0 ? null : rank
}

export function sortInterfaces(rows:readonly NetworkInterface[], sort:InterfaceSort) {
  if (!sort) return rows
  const direction = sort.descending ? -1 : 1
  return [...rows].sort((a,b)=>{
    const byName = a.name<b.name ? -1 : a.name>b.name ? 1 : 0
    if (sort.column==='name') return direction*byName
    const left = sortValue(a,sort.column)
    const right = sortValue(b,sort.column)
    if (left===right) return byName
    if (left===null) return 1
    if (right===null) return -1
    return direction*(left-right)
  })
}
