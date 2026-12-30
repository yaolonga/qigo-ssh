import type { ListeningPort } from './api'

export type PortFilter = 'all' | ListeningPort['protocol']
export const portFilters = {all:'全部',tcp:'TCP',udp:'UDP'}

function compare(a:string,b:string) {
  return a<b ? -1 : a>b ? 1 : 0
}

// Multiple sockets can share an endpoint. Use the visible owners (in PID
// order from the backend) to keep those rows in a consistent order too.
function byEndpoint(a:ListeningPort,b:ListeningPort) {
  const order = compare(a.protocol,b.protocol) || a.port-b.port || compare(a.address,b.address)
  if (order) return order
  for (let i=0;i<Math.min(a.processes.length,b.processes.length);i++) {
    const x = a.processes[i], y = b.processes[i]
    const diff = x.pid-y.pid || compare(x.name,y.name)
    if (diff) return diff
  }
  return a.processes.length-b.processes.length
}

export function portList(rows:ListeningPort[], query:string, filter:PortFilter) {
  const needle = query.trim().toLowerCase()
  const counts = {all:rows.length,tcp:0,udp:0}
  const matches = rows.filter(row=>{
    counts[row.protocol]++
    return (filter==='all' || row.protocol===filter) && (!needle ||
      String(row.port).includes(needle) || row.address.toLowerCase().includes(needle) ||
      row.processes.some(p=>p.name.toLowerCase().includes(needle)))
  })
  return {counts,matches:matches.sort(byEndpoint)}
}
