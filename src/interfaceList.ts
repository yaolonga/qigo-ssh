import type { NetworkInterface } from './api'

export function interfaceList(rows:NetworkInterface[], query:string) {
  const needle = query.trim().toLowerCase()
  const contains = (value:string)=>value.toLowerCase().includes(needle)
  const counts = {all:rows.length,up:0}
  const matches = rows.filter(row=>{
    if (row.up) counts.up++
    return !needle || contains(row.name) || (row.mac && contains(row.mac)) ||
      row.ipv4.some(contains) || row.ipv6.some(contains)
  })
  return {counts,matches}
}
