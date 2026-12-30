import type { Profile } from './api'
import { quickConnectMatches, type quickConnectSummary } from './quickConnectSummary'

// The scopes overlap. Use the full summary even when the current list is empty.
export function quickConnectScopes(summary:ReturnType<typeof quickConnectSummary>) {
  return [
    {value:'all',label:'全部连接',count:summary.total},
    {value:'favorites',label:'收藏',count:summary.favorites},
    {value:'opened',label:'已打开',count:summary.opened},
    {value:'used',label:'最近使用过',count:summary.used},
  ] as const
}
export type QuickConnectScope = ReturnType<typeof quickConnectScopes>[number]['value']

export function filterQuickConnect(servers:Profile[], openIds:ReadonlySet<string>, scope:QuickConnectScope, query:string, group:string) {
  const matches = quickConnectMatches(servers,query,group)
  switch (scope) {
    case 'all': return matches
    case 'favorites': return matches.filter(p=>p.favorite)
    case 'opened': return matches.filter(p=>openIds.has(p.id))
    case 'used': return matches.filter(p=>Number.isFinite(p.lastUsedAt))
  }
}
