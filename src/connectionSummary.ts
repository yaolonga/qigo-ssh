import { pinned, type Profile } from './api'

export function connectionSummary(servers:readonly Profile[]) {
  const ids = new Set(servers.map(p=>p.id))
  const groups = new Set<string>()
  let favorites = 0, tagged = 0, viaJump = 0, missingJumps = 0, mcp = 0, fixed = 0
  for (const p of servers) {
    groups.add(p.group ?? '')
    if (p.favorite) favorites++
    if (p.tags?.some(tag=>tag.trim())) tagged++
    // Count configured direct references, including those whose target is gone.
    if (p.jumpProfileId) {
      viaJump++
      if (!ids.has(p.jumpProfileId)) missingJumps++
    }
    if (p.mcp) mcp++
    if (pinned(p)) fixed++
  }
  return {total:servers.length,favorites,groups:groups.size,tagged,viaJump,missingJumps,mcp,fixed}
}

function csvCell(value:string | number) {
  let text = String(value)
  if (/^[\s\p{Cf}\p{Cc}]*[=+@＝＋＠－\t\r\n-]/u.test(text)) text = "'"+text
  return /[",\r\n]/.test(text) ? '"'+text.replaceAll('"','""')+'"' : text
}

// IDs are only for resolving the immediate jump name. Keep private fields out of the exporter.
type InventoryEntry = Pick<Profile,'id'|'name'|'group'|'tags'|'host'|'port'|'username'|'auth'|'jumpProfileId'|'mcp'|'favorite'>

export function connectionCsv(servers:readonly InventoryEntry[]) {
  const names = new Map(servers.map(p=>[p.id,p.name]))
  const lines = ['名称,分组,标签,主机,端口,用户名,认证方式,跳板连接名,MCP 授权,收藏']
  for (const p of servers) {
    const jumpName = p.jumpProfileId ? names.get(p.jumpProfileId) ?? '' : ''
    lines.push([
      p.name,p.group ?? '',p.tags?.join(',') ?? '',p.host,p.port,p.username,
      p.auth==='key' ? '私钥' : '密码',jumpName,p.mcp ? '是' : '否',p.favorite ? '是' : '否',
    ].map(csvCell).join(','))
  }
  return lines.join('\r\n')+'\r\n'
}

export function connectionFileName(now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `harbor-connections-${date}.csv`
}
