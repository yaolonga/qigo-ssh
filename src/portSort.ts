import type { ListeningPort } from './api'
import { addressScope } from './portRisk'

export const portColumns = {port:'端口',protocol:'协议',scope:'范围'}
export type PortColumn = keyof typeof portColumns
export type PortSort = {column:PortColumn; descending:boolean} | null

export function nextPortSort(current:PortSort, column:PortColumn) {
  return {column,descending:current?.column===column && !current.descending}
}

const protocols = {tcp:0,udp:1}
const scopes = ['wildcard','loopback']

function rank(row:ListeningPort, column:PortColumn, direction:number) {
  if (column==='port') return direction*row.port
  if (column==='protocol') return direction*protocols[row.protocol]
  // addressScope groups unrecognized addresses with 'other'. Keep both last.
  const index = scopes.indexOf(addressScope(row.address))
  return index<0 ? scopes.length : direction*index
}

export function sortPorts(matches:readonly ListeningPort[], sort:PortSort) {
  if (!sort) return matches
  const direction = sort.descending ? -1 : 1
  // Classify IPv6 literals once per row. Stable ties retain portList's owner order.
  return matches.map(row=>({row,key:rank(row,sort.column,direction)}))
    .sort(({row:a,key:x},{row:b,key:y})=>x-y ||
      protocols[a.protocol]-protocols[b.protocol] || a.port-b.port ||
      (a.address<b.address ? -1 : a.address>b.address ? 1 : 0))
    .map(entry=>entry.row)
}
