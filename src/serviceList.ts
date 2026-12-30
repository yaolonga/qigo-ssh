import type { JournalEntry, Service } from './api'

export const serviceFilters = {
  all:'全部状态', running:'运行中', failed:'失败', stopped:'已停止', other:'其他',
}
export type ServiceFilter = keyof typeof serviceFilters

// An active oneshot unit may have already exited. Keep it separate from
// running processes and from inactive units.
export function serviceState(unit:Service) {
  if (unit.active==='active' && unit.sub==='running') return 'running'
  if (unit.active==='failed') return 'failed'
  if (unit.active==='inactive') return 'stopped'
  return 'other'
}

export function serviceList(units:Service[], query:string, filter:ServiceFilter) {
  const needle = query.trim().toLowerCase()
  const counts = {all:units.length,running:0,failed:0,stopped:0,other:0}
  const matches = units.filter(unit=>{
    const state = serviceState(unit)
    counts[state]++
    return (filter==='all' || state===filter) &&
      (!needle || unit.name.toLowerCase().includes(needle) || unit.description.toLowerCase().includes(needle))
  })
  return {counts,matches}
}

// The server independently checks this alphabet and membership in this
// session's last successful service list.
export function supportsJournal(name:string) {
  return name.length<=255 && !name.includes('..') && /^[A-Za-z0-9][A-Za-z0-9:._@-]*\.service$/.test(name)
}

// One plain text representation for display, literal search and clipboard.
export function journalLines(entries:readonly JournalEntry[], query:string) {
  const needle = query.trim().toLowerCase()
  const lines = entries.map(({timestamp,message})=>new Date(timestamp).toISOString()+' '+message)
  return needle ? lines.filter(line=>line.toLowerCase().includes(needle)) : lines
}

// Keep the alert short and local even if the IPC bridge rejects with details.
export function journalError(error:unknown) {
  const reason = typeof error==='string' ? error : ''
  if (reason.includes('超时')) return '读取超时'
  if (reason.includes('断开')) return '连接已断开'
  if (reason.includes('找不到 journalctl')) return '缺少 journalctl'
  if (reason.includes('服务名')) return '请刷新服务列表'
  if (reason.includes('权限')) return '请检查权限或版本'
  if (reason.includes('超过')) return '日志超限'
  if (reason.includes('格式')) return '日志格式异常'
  return '读取失败'
}
