import type { Snippet } from './api'

export const snippetColumns = {
  name:{label:'名称',hint:'名称中的数字按数值比较'},
  length:{label:'命令长度',hint:'按 Unicode 码点计数，包含首尾空格'},
}
export type SnippetColumn = keyof typeof snippetColumns
export type SnippetSort = {column:SnippetColumn; descending:boolean} | null

export function nextSnippetSort(current:SnippetSort, column:SnippetColumn) {
  return {column,descending:current?.column===column && !current.descending}
}

const natural = new Intl.Collator('zh-CN',{numeric:true})

export function sortSnippets(rows:readonly Snippet[], sort:SnippetSort=null) {
  if (!sort) return rows
  // Reverse the comparison only. Stable ties keep library order in both directions.
  const direction = sort.descending ? -1 : 1
  if (sort.column==='name') {
    return [...rows].sort((a,b)=>direction*natural.compare(a.name,b.name))
  }
  // Match snippetStats and count each command once, outside the comparator.
  return rows.map(row=>({row,length:[...row.command].length}))
    .sort((a,b)=>direction*(a.length-b.length))
    .map(({row})=>row)
}
