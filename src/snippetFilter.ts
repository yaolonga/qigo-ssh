import type { Snippet, SnippetDraft } from './api'
import { examples } from './snippet'

// Each option reads its count from the full library's snippetSummary.
export const snippetFilters = [
  {value:'all',label:'全部',count:'total'},
  {value:'with',label:'有说明',count:'withDescription'},
  {value:'without',label:'无说明',count:'withoutDescription'},
] as const
export type SnippetFilter = typeof snippetFilters[number]['value']

export function filterSnippets(rows:readonly Snippet[]|undefined, query:string, filter:SnippetFilter='all') {
  const needle = query.trim().toLowerCase()
  const matchesQuery = (row:Omit<SnippetDraft,'id'>) => !needle ||
    [row.name,row.command,row.description].some(text=>text.toLowerCase().includes(needle))
  const active = !!needle || filter!=='all'
  const matches = active ? rows?.filter(row=>{
    if (filter!=='all') {
      const group = row.description.trim() ? 'with' : 'without'
      if (group!==filter) return false
    }
    return matchesQuery(row)
  }) : rows
  return {matches,builtins:examples.filter(matchesQuery),active}
}
