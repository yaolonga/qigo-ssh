import { address, type Profile } from './api'
import { groupLabel } from './connectionList'

export const connectionScopeLabels = {
  all:'全部', favorite:'收藏', jump:'经跳板', mcp:'MCP 已授权',
}
export type ConnectionScope = keyof typeof connectionScopeLabels
export const connectionScopes = Object.keys(connectionScopeLabels) as ConnectionScope[]

export type ConnectionFilters = {
  query:string
  group:string
  tag:string
  scope:ConnectionScope
}
export const allConnectionFilters:ConnectionFilters = {query:'',group:'',tag:'',scope:'all'}

export function filterConnections(ranked:readonly Profile[], filters:ConnectionFilters) {
  const {query,group,tag,scope} = filters
  const needle = query.trim().toLowerCase()
  const filtering = !!(needle || group || tag || scope!=='all')
  const counts = {all:0,favorite:0,jump:0,mcp:0}
  const groupOptions = new Map<string,string>()
  const tagOptions = new Set<string>()
  const matches:Profile[] = []
  for (const p of ranked) {
    // Scopes overlap. Count configured jumps (even broken references) and saved MCP grants.
    const included = {all:true,favorite:p.favorite,jump:!!p.jumpProfileId,mcp:p.mcp}
    for (const key of connectionScopes) if (included[key]) counts[key]++

    // Keep every option available, including the empty group distinct from "all".
    const name = p.group ?? ''
    const value = 'group:'+name
    groupOptions.set(value,groupLabel(name))
    const tags = p.tags ?? []
    for (const t of tags) tagOptions.add(t)

    if (!included[scope]) continue
    if (group && group!==value) continue
    if (tag && !tags.includes(tag)) continue
    if (needle && !(p.name+' '+address(p)).toLowerCase().includes(needle)) continue
    matches.push(p)
  }
  return {matches,counts,groupOptions,tagOptions,filtering}
}
