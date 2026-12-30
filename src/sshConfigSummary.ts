import type { SshConfigRow } from './api'

export const sshConfigFilters = {
  all:'全部', ready:'可导入', conflict:'冲突', blocked:'其他受阻', unselected:'未勾选',
}
export type SshConfigFilter = keyof typeof sshConfigFilters
type Match = {row:SshConfigRow; index:number; status:Exclude<SshConfigFilter,'all'>}

// The desktop and demo expose unresolved conflicts only through blocked.
// A successful rename is a warning on an importable row.
const conflicts = new Set(['连接名称重复','地址、端口和用户名重复','名称和登录目标均重复'])

function statusOf(row:SshConfigRow) {
  if (row.blocked) return conflicts.has(row.blocked) ? 'conflict' : 'blocked'
  return row.requested ? 'ready' : 'unselected'
}

export function sshConfigSummary(rows:readonly SshConfigRow[], filter:SshConfigFilter='all', warningsOnly=false) {
  const counts = {all:rows.length,ready:0,conflict:0,blocked:0,unselected:0,warned:0}
  const matches:Match[] = []
  rows.forEach((row,index)=>{
    const status = statusOf(row)
    counts[status]++
    if (row.warnings.length) counts.warned++
    // select_ssh_config needs the original zero-based index, even across pages.
    if ((filter==='all' || filter===status) && (!warningsOnly || row.warnings.length)) {
      matches.push({row,index,status})
    }
  })
  return {counts:{...counts,skipped:counts.all-counts.ready},matches}
}

function csvCell(value:string | number) {
  let text = String(value)
  // Neutralize formula prefixes before quoting delimiters and embedded quotes.
  if (/^[\s\p{Cf}\p{Cc}]*[=+@＝＋＠－\t\r\n-]/u.test(text)) text = "'"+text
  return /[",\r\n]/.test(text) ? '"'+text.replaceAll('"','""')+'"' : text
}

export function sshConfigCsv(matches:readonly Match[]) {
  const lines = ['名称,主机,端口,用户名,状态,警告数,行号']
  for (const {row,status} of matches) {
    // Only these columns may leave the preview. Never serialize diagnostics or authentication data.
    lines.push([
      row.name,row.host,row.port,row.username,sshConfigFilters[status],row.warnings.length,row.line,
    ].map(csvCell).join(','))
  }
  return lines.join('\r\n')+'\r\n'
}

export function sshConfigFileName(now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `harbor-ssh-config-${date}.csv`
}
