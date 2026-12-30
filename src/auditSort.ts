import { auditCategories, type AuditEvent } from './api'
import { auditResult } from './auditFilter'

export const auditColumns = {
  timestamp:{label:'时间',hint:'按毫秒比较，无效时间始终排在最后'},
  category:{label:'类别',hint:'升序按类别筛选菜单的顺序，其他类别归为一组'},
  result:{label:'结果',hint:'升序依次为成功（含恢复）、失败（含超限）、取消'},
}
export type AuditColumn = keyof typeof auditColumns
export type AuditSort = {column:AuditColumn; descending:boolean} | null

export function nextAuditSort(current:AuditSort, column:AuditColumn) {
  return {column,descending:current?.column===column && !current.descending}
}

// Match the unsigned Unix milliseconds accepted by the audit reader and Date.
export function validAuditTime(timestamp:number) {
  return Number.isInteger(timestamp) && timestamp>=0 && timestamp<=8_640_000_000_000_000
}

const categories = new Map(Object.keys(auditCategories).map((key,index)=>[key,index]))

function categoryRank(event:AuditEvent) {
  return categories.get(event.category) ?? categories.size
}

function resultRank(event:AuditEvent) {
  return auditResult(event)==='取消' ? 2 : event.success ? 0 : 1
}

export function sortAudit(matches:readonly AuditEvent[], sort:AuditSort=null) {
  if (!sort) return matches
  const {column,descending} = sort
  const direction = descending ? -1 : 1
  // Stable sort preserves the reader's order within each group, even when descending.
  return [...matches].sort((a,b)=>{
    if (column==='category') return direction*(categoryRank(a)-categoryRank(b))
    if (column==='result') return direction*(resultRank(a)-resultRank(b))
    if (!validAuditTime(a.timestamp)) return validAuditTime(b.timestamp) ? 1 : 0
    if (!validAuditTime(b.timestamp)) return -1
    return direction*(a.timestamp-b.timestamp)
  })
}
