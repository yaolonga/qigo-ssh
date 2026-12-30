import type { reachabilitySnapshot } from './reachabilityExport'

export const reachabilityColumns = {
  latencyMs:{label:'延迟',hint:'包含不可达时的耗时，无有效延迟的结果始终排最后'},
  name:{label:'名称',hint:'按连接名比较，名称中的数字按数值排列'},
  status:{label:'状态',hint:'升序为可达、不可达，未知始终排最后'},
}
export type ReachabilityColumn = keyof typeof reachabilityColumns
export type ReachabilitySort = {column:ReachabilityColumn; descending:boolean} | null
type ResultRow = ReturnType<typeof reachabilitySnapshot>['rows'][number]

export function nextSort(current:ReachabilitySort, column:ReachabilityColumn) {
  return {column,descending:current?.column===column && !current.descending}
}

const natural = new Intl.Collator('zh-CN',{numeric:true})

function sortValue({name,status,latencyMs}:ResultRow, column:ReachabilityColumn) {
  // Only completed checks belong in the snapshot. An unknown result still has a name.
  if (status!=='reachable' && status!=='unreachable' && status!=='unknown') return null
  if (column==='name') return typeof name==='string' && name.trim() ? name : null
  if (status==='unknown') return null
  if (column==='status') return status==='reachable' ? 0 : 1
  // TCP replies include whole milliseconds even when the connection failed.
  return latencyMs!=null && Number.isSafeInteger(latencyMs) && latencyMs>=0 ? latencyMs : null
}

export function sortReachability(rows:readonly ResultRow[], sort:ReachabilitySort=null) {
  if (!sort) return rows
  const {column,descending} = sort
  return [...rows].sort((a,b)=>{
    const left = sortValue(a,column)
    const right = sortValue(b,column)
    // Stable ties keep the saved connection order, including the missing values at the end.
    if (left===right) return 0
    if (left===null) return 1
    if (right===null) return -1
    const order = typeof left==='string' && typeof right==='string'
      ? natural.compare(left,right) : left<right ? -1 : 1
    return descending ? -order : order
  })
}
