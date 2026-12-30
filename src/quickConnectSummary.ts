import type { Profile } from './api'
import { groupLabel, quickMatches } from './connectionList'

// Match the sidebar's option values. An empty value means all groups.
const groupValue = (name:string) => 'group:' + (name ?? '')

export function quickConnectSummary(servers:readonly Profile[],openIds:ReadonlySet<string>) {
  const names = new Set<string>()
  let favorites = 0, opened = 0, used = 0
  for (const p of servers) {
    names.add(p.group ?? '')
    if (p.favorite) favorites++
    if (openIds.has(p.id)) opened++
    if (Number.isFinite(p.lastUsedAt)) used++
  }
  const groups = [...names].map(name=>({value:groupValue(name),label:groupLabel(name)}))
  return {total:servers.length,favorites,opened,used,groups}
}

export function quickConnectMatches(servers:Profile[],query:string,group:string) {
  const rows = group ? servers.filter(p=>groupValue(p.group)===group) : servers
  return quickMatches(rows,query)
}
