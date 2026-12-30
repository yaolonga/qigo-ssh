import type { Profile, Reachability } from './api'

export type Check = {
  phase:'queued' | 'running' | 'done'
  time?:Date
  result?:Reachability
  failure?:string
}

export const reachabilityFilters = {all:'全部结果',reachable:'可达',unreachable:'不可达',unknown:'未知'}
export type ReachabilityFilter = keyof typeof reachabilityFilters

type ResultRow = Pick<Profile,'id'|'name'|'host'|'port'> & {
  status:Exclude<ReachabilityFilter,'all'>
  latencyMs?:number
  time?:Date
  errorSummary:string
  isJump?:boolean
  checkedName:string
}

export function reachabilitySnapshot(index:ReadonlyMap<string,Profile>, checks:ReadonlyMap<string,Check>) {
  const rows:ResultRow[] = []
  const counts = {reachable:0,unreachable:0,unknown:0}
  const progress = {unchecked:0,queued:0,running:0}
  for (const {id,name,host,port} of index.values()) {
    const check = checks.get(id)
    // A retry keeps the old time and result on the button until it finishes.
    if (check?.phase !== 'done') {
      progress[check?.phase ?? 'unchecked']++
      continue
    }
    const {result,time} = check
    const status = !result ? 'unknown' : result.reachable ? 'reachable' : 'unreachable'
    counts[status]++
    rows.push({
      id,name,host,port,status,time,latencyMs:result?.latencyMs,
      // Only the typed TCP reply has a public message. Omit raw IPC exceptions.
      errorSummary:!result ? '检测失败' : result.reachable ? '' : result.message,
      isJump:result?.isJump,
      checkedName:result?.checkedName ?? '',
    })
  }
  const share = (count:number)=>({count,percent:rows.length ? Math.round(100*count/rows.length) : 0})
  const summary = {
    all:share(rows.length),reachable:share(counts.reachable),
    unreachable:share(counts.unreachable),unknown:share(counts.unknown),
  }
  return {rows,summary,progress}
}

export function reachabilityAddress({host,port}:Pick<Profile,'host'|'port'>) {
  return (host.includes(':') ? '['+host+']' : host)+':'+port
}

export function filterReachability(rows:readonly ResultRow[], filter:ReachabilityFilter, query:string) {
  const needle = query.trim().toLowerCase()
  return rows.filter(row=>(filter==='all' || row.status===filter) && (!needle ||
    [row.name,reachabilityAddress(row),row.checkedName,row.errorSummary]
      .some(field=>field.toLowerCase().includes(needle))))
}

function csvCell(value:string|number) {
  let text = String(value)
  // CSV quoting alone does not stop a spreadsheet interpreting a formula.
  if (/^[\s\p{Cf}\p{Cc}]*[=+@＝＋＠－\t\r\n-]/u.test(text)) text = "'"+text
  return /[",\r\n]/.test(text) ? '"'+text.replaceAll('"','""')+'"' : text
}

export function reachabilityCsv(matches:readonly ResultRow[]) {
  const lines = ['连接名,目标地址,目标端口,状态,延迟(ms),检查时间(UTC),错误摘要,检测范围,入口名称']
  for (const row of matches) {
    lines.push([
      row.name,row.host,row.port,reachabilityFilters[row.status],row.latencyMs ?? '',
      row.time?.toISOString() ?? '',row.errorSummary,
      row.isJump==null ? '' : row.isJump ? '仅测跳板机' : '直连',row.checkedName,
    ].map(csvCell).join(','))
  }
  return lines.join('\r\n')+'\r\n'
}

export function reachabilityFileName(now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `harbor-reachability-${date}.csv`
}
