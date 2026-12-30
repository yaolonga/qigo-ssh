import type { reachabilityView } from './reachabilityFilter'

type Row = ReturnType<typeof reachabilityView>['rows'][number]
export type LatencyResult = Pick<Row,'status'|'latencyMs'>

const normalFrom = 20, slowFrom = 100, verySlowFrom = 300
export const bandFilters = {
  all:{label:'全部档位',hint:'保留检测状态、搜索和排序，显示所有延迟档位'},
  fast:{label:'极快',hint:`可达，0–${normalFrom-1} ms`},
  normal:{label:'正常',hint:`可达，${normalFrom}–${slowFrom-1} ms`},
  slow:{label:'偏慢',hint:`可达，${slowFrom}–${verySlowFrom-1} ms`},
  verySlow:{label:'很慢',hint:`可达，≥ ${verySlowFrom} ms`},
  unreachable:{label:'不可达',hint:'TCP 建连失败，耗时有效'},
  unchecked:{label:'未检测',hint:'未发起、等待检测或检测中'},
  unknown:{label:'未知',hint:'检测已结束，但状态未知或延迟无效'},
}
export type BandFilter = keyof typeof bandFilters

export function reachabilityBand({status,latencyMs}:LatencyResult):Exclude<BandFilter,'all'> {
  // A retry can retain the old reply until the new check finishes.
  if (status==='unchecked' || status==='queued' || status==='running') return 'unchecked'
  if (status!=='reachable' && status!=='unreachable') return 'unknown'
  // Match the sorter's whole-millisecond rule. A failed probe also has an elapsed time.
  if (latencyMs==null || !Number.isSafeInteger(latencyMs) || latencyMs<0) return 'unknown'
  if (status==='unreachable') return 'unreachable'
  if (latencyMs<normalFrom) return 'fast'
  if (latencyMs<slowFrom) return 'normal'
  return latencyMs<verySlowFrom ? 'slow' : 'verySlow'
}

// Unlike the completed-only status percentages, the bands include pending rows.
export function reachabilityBandSummary(rows:readonly LatencyResult[]) {
  const counts = {all:rows.length,fast:0,normal:0,slow:0,verySlow:0,unreachable:0,unchecked:0,unknown:0}
  for (const row of rows) counts[reachabilityBand(row)]++
  return (Object.keys(bandFilters) as BandFilter[]).map(key=>{
    const count = counts[key]
    return {key,...bandFilters[key],count,percent:rows.length ? Math.round(100*count/rows.length) : 0}
  })
}

// Narrow the existing status/search matches without changing their stable sort or CSV fields.
export function filterReachabilityBands(matches:readonly Row[], band:BandFilter='all') {
  if (band==='all' || typeof band!=='string' || !Object.hasOwn(bandFilters,band)) return matches
  return matches.filter(row=>reachabilityBand(row)===band)
}
