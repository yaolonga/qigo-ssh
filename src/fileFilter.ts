import type { Entry } from './api'

export const fileFilters = {all:'全部',dir:'目录',file:'普通文件',other:'其他'}
export type FileFilter = keyof typeof fileFilters

// Keep unexpected IPC values out of both the filter and directory summary counters.
export function withFileKind(entry:Entry):Entry {
  const {kind} = entry
  return kind==='dir' || kind==='file' || kind==='other' ? entry : {...entry,kind:'other'}
}

export function filterFiles(entries:readonly Entry[], query:string, filter:FileFilter) {
  const counts = {all:entries.length,dir:0,file:0,other:0}
  const needle = query.trim().toLowerCase()
  const matches:Entry[] = []
  for (const entry of entries) {
    const row = withFileKind(entry)
    counts[row.kind]++
    if (filter!=='all' && row.kind!==filter) continue
    if (!needle || row.name.toLowerCase().includes(needle)) matches.push(row)
  }
  return {counts,matches}
}

// Only the hidden count depends on the view. Select-all and download keep listing order.
export function fileSelection(entries:readonly Entry[], matches:readonly Entry[], selected:ReadonlySet<string>) {
  const files = entries.filter(f=>f.kind==='file')
  const chosen = files.filter(f=>selected.has(f.name))
  const visible = matches.filter(f=>f.kind==='file' && selected.has(f.name))
  return {files,chosen,hidden:chosen.length-visible.length}
}
