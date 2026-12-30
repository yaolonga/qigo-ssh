import type { Profile } from './api'

export const fingerprintFilters = {all:'全部状态', pinned:'已固定', missing:'未固定', invalid:'格式异常'}
export type FingerprintFilter = keyof typeof fingerprintFilters
export type FingerprintFormat = 'json' | 'csv'

// Use the same formatted address and pin validation as the panel.
type FingerprintRow = {profile:Profile; address:string; fixed:boolean}

function status({profile,fixed}:FingerprintRow) {
  return fixed ? 'pinned' : profile.fingerprint == null ? 'missing' : 'invalid'
}

export function fingerprintList(rows:readonly FingerprintRow[], query:string, filter:FingerprintFilter) {
  const needle = query.trim().toLowerCase()
  const counts = {all:rows.length,pinned:0,missing:0,invalid:0}
  const matches = rows.filter(row=>{
    const state = status(row)
    // Hidden invalid pins must still block changes to the entire snapshot.
    counts[state]++
    if (filter !== 'all' && state !== filter) return false
    const {profile,address,fixed} = row
    return !needle || (profile.name+' '+address).toLowerCase().includes(needle) ||
      (fixed && profile.fingerprint?.toLowerCase().includes(needle))
  })
  return {counts,matches}
}

// Never serialize the login address, the whole profile or an invalid pin.
function exportRow(row:FingerprintRow) {
  const {name,host,port,fingerprint} = row.profile
  return {name,host,port,status:fingerprintFilters[status(row)],fingerprint:row.fixed ? fingerprint : null}
}

export function fingerprintJson(rows:readonly FingerprintRow[]) {
  return JSON.stringify(rows.map(exportRow),null,2)
}

function csvCell(value:string | number | null) {
  let text = String(value ?? '')
  if (/^\s*[=+@-]/.test(text)) text = "'" + text
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g,'""') + '"' : text
}

export function fingerprintCsv(rows:readonly FingerprintRow[]) {
  const columns = ['name','host','port','status','fingerprint'] as const
  const lines = rows.map(row=>{
    const fields = exportRow(row)
    return columns.map(key=>csvCell(fields[key])).join(',')
  })
  return [columns.join(','),...lines].join('\r\n') + '\r\n'
}

export function fingerprintFileName(format:FingerprintFormat, now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `harbor-fingerprints-${date}.${format}`
}
