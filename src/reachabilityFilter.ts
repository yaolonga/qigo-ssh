import type { Profile } from './api'
import {
  filterReachability, reachabilityCsv, reachabilityFilters, reachabilitySnapshot, type Check,
} from './reachabilityExport'
import { sortReachability, type ReachabilitySort } from './reachabilitySort'

export const statusFilters = {...reachabilityFilters,all:'全部',unchecked:'未检测'}
export type StatusFilter = keyof typeof statusFilters
export const statusLabels = {...statusFilters,queued:'等待检测',running:'检测中'}

type ResultRow = ReturnType<typeof reachabilitySnapshot>['rows'][number]
type PendingRow = Omit<ResultRow,'status'> & {status:'unchecked'|'queued'|'running'}
type Row = ResultRow | PendingRow

function pendingRow({id,name,host,port}:Pick<Profile,'id'|'name'|'host'|'port'>, phase?:Check['phase']|'unchecked'):PendingRow {
  // Never copy the old reply, time or failure retained on a retry button.
  const status = phase==='queued' || phase==='running' ? phase : 'unchecked'
  return {id,name,host,port,status,checkedName:'',errorSummary:''}
}

// Keep the original completed-only summary and insert missing rows in saved order.
export function reachabilityView(index:ReadonlyMap<string,Profile>, checks:ReadonlyMap<string,Check>) {
  const current = new Map<string,Check>()
  for (const id of index.keys()) {
    const check = checks.get(id)
    if (check?.phase==='queued' || check?.phase==='running') current.set(id,check)
    else if (check?.phase==='done') {
      // A malformed reply is a finished check without a usable TCP result.
      current.set(id,typeof check.result?.reachable==='boolean' ? check : {phase:'done',time:check.time})
    }
  }
  const {rows:completed,summary,progress} = reachabilitySnapshot(index,current)
  const byId = new Map(completed.map(row=>[row.id,row]))
  const rows:Row[] = []
  for (const profile of index.values()) {
    rows.push(byId.get(profile.id) ?? pendingRow(profile,current.get(profile.id)?.phase))
  }
  return {rows,summary,progress}
}

function pending(row:Row):row is PendingRow {
  return row.status==='unchecked' || row.status==='queued' || row.status==='running'
}

// The existing search and sort take completed rows. Use their missing-value
// rules for pending rows, retaining the actual phase for the list and CSV.
type SearchRow = ResultRow & {pendingRow?:PendingRow}

export function filterReachabilityRows(rows:readonly Row[], filter:StatusFilter='all', query='', sort:ReachabilitySort=null) {
  if (typeof filter!=='string' || !Object.hasOwn(statusFilters,filter)) filter = 'all'
  const counts = {all:rows.length,reachable:0,unreachable:0,unknown:0,unchecked:0}
  const candidates:SearchRow[] = []
  for (const row of rows) {
    if (pending(row)) {
      counts.unchecked++
      if (filter!=='all' && filter!=='unchecked') continue
      const clean = pendingRow(row,row.status)
      candidates.push({...clean,status:'unknown',pendingRow:clean})
    } else {
      const status = row.status==='reachable' || row.status==='unreachable' ? row.status : 'unknown'
      counts[status]++
      if (filter!=='all' && filter!==status) continue
      const {id,name,host,port} = row
      candidates.push(row.status===status ? row : {id,name,host,port,status,checkedName:'',errorSummary:'检测失败'})
    }
  }
  const found = filterReachability(candidates,'all',query)
  const matches = sortReachability(found,sort).map((row:SearchRow)=>row.pendingRow ?? row)
  return {counts,matches}
}

// Match the completed exporter's quoting and formula protection for saved fields.
function csvCell(value:string|number) {
  let text = String(value)
  if (/^[\s\p{Cf}\p{Cc}]*[=+@＝＋＠－\t\r\n-]/u.test(text)) text = "'"+text
  return /[",\r\n]/.test(text) ? '"'+text.replaceAll('"','""')+'"' : text
}

export function reachabilityViewCsv(matches:readonly Row[]) {
  if (matches.every((row):row is ResultRow=>!pending(row))) return reachabilityCsv(matches)
  const header = reachabilityCsv([])
  return header + matches.map(row=>{
    if (!pending(row)) return reachabilityCsv([row]).slice(header.length)
    return [row.name,row.host,row.port,statusLabels[row.status],'','','','',''].map(csvCell).join(',')+'\r\n'
  }).join('')
}
