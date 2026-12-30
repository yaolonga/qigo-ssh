import type { AuditEvent, auditCategories } from './api'

export type AuditFilters = {
  category:string
  action:string
  result:'all' | 'success' | 'failed'
  range:'all' | 'today' | 'week'
  query:string
  /** Optional for callers using the pre-source filter shape. Missing means all sources. */
  source?:AuditSourceFilter
}

export type AuditSourceFilter = 'all' | 'desktop' | 'mcp'

export const allAudits:AuditFilters = {category:'',action:'',result:'all',range:'all',query:'',source:'all'}

/** The audit reader currently emits desktop or mcp. Unknown values stay in the desktop bucket. */
export const auditSourceKey = (e:AuditEvent):Exclude<AuditSourceFilter,'all'> => e.source === 'mcp' ? 'mcp' : 'desktop'
export const auditSource = (e:AuditEvent) => auditSourceKey(e) === 'mcp' ? 'MCP' : '桌面端'
export const auditTool = (e:AuditEvent) => e.tool === 'unknown' ? '未知工具' : e.tool
export const auditCategory = (e:AuditEvent, labels:typeof auditCategories) =>
  Object.hasOwn(labels,e.category) ? labels[e.category] : '其他'

function cancelled(e:AuditEvent) {
  return e.category === 'sftp' && (e.action === 'cancelUpload' || e.action === 'cancelDownload')
}

export function auditResult(e:AuditEvent) {
  if (cancelled(e)) return '取消'
  if (e.category === 'metrics') return e.success ? '恢复' : '超限'
  return e.success ? '成功' : '失败'
}

export function filterAudit(events:readonly AuditEvent[], filters:AuditFilters, now:number, labels:typeof auditCategories) {
  const {category,action,result,range,query,source='all'} = filters
  const needle = query.trim().toLowerCase()
  // Count local calendar days, including today, across changes in UTC offset.
  const first = new Date(now)
  if (range === 'week') first.setDate(first.getDate()-6)
  const start = first.setHours(0,0,0,0)
  return events.filter(e=>{
    if (source !== 'all' && source !== auditSourceKey(e)) return false
    if (category && e.category !== category) return false
    if (action && e.action !== action) return false
    if (result !== 'all' && (cancelled(e) || e.success !== (result === 'success'))) return false
    if (range !== 'all' && !(e.timestamp >= start && e.timestamp <= now)) return false
    return !needle || [e.serverId,e.serverName,auditSource(e),String(e.processId),auditCategory(e,labels),
      e.action,e.summary,auditTool(e),e.command,e.fileName,e.snippetName,auditResult(e)]
      .some(value=>value?.toLowerCase().includes(needle))
  })
}

// Keep both exports limited to the existing audit fields, even if the snapshot grows.
const columns:(keyof AuditEvent)[] = [
  'timestamp','source','processId','category','action','serverId','serverName','success','summary',
  'fileName','sizeBytes','snippetName','tool','command','durationMs',
]

export function auditJson(events:readonly AuditEvent[]) {
  return JSON.stringify(events,columns,2)
}

function csvCell(value:AuditEvent[keyof AuditEvent]) {
  let text = String(value ?? '')
  if (/^\s*[=+@-]/.test(text)) text = "'" + text
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g,'""') + '"' : text
}

export function auditCsv(events:readonly AuditEvent[]) {
  const rows = events.map(e=>columns.map(key=>csvCell(e[key])).join(','))
  return [columns.join(','),...rows].join('\r\n') + '\r\n'
}

export type AuditFormat = 'json' | 'csv'

export function auditFileName(format:AuditFormat, now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `harbor-audit-${date}.${format}`
}
