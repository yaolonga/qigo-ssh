import type { ContainerRow } from './api'

export type ContainerFilter = 'all' | ContainerRow['group']
export const containerFilters = {all:'全部', running:'运行中', stopped:'已停止', other:'其他'}

function compare(a:string,b:string) {
  return a<b ? -1 : a>b ? 1 : 0
}

export function containerList(rows:ContainerRow[], query:string, filter:ContainerFilter) {
  const needle = query.trim().toLowerCase()
  const counts = {all:rows.length,running:0,stopped:0,other:0}
  const matches = rows.filter(row=>{
    counts[row.group]++
    return (filter==='all' || row.group===filter) && (!needle ||
      [row.name,row.image,row.id].some(value=>value.toLowerCase().includes(needle)))
  })
  // Docker can change the order on refresh. Use a deterministic final key
  // and sort only the filtered copy, never the received snapshot.
  matches.sort((a,b)=>Number(b.group==='running')-Number(a.group==='running') ||
    compare(a.name.toLowerCase(),b.name.toLowerCase()) || compare(a.id,b.id))
  return {counts,matches}
}
