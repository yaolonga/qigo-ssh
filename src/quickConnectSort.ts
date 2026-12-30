import type { Profile } from './api'

export const quickConnectColumns = {name:'名称',group:'分组'}
export type QuickConnectColumn = keyof typeof quickConnectColumns
export type QuickConnectSort = {column:QuickConnectColumn; descending:boolean} | null

export function nextSort(current:QuickConnectSort, column:QuickConnectColumn) {
  return {column,descending:current?.column===column && !current.descending}
}

const natural = new Intl.Collator('zh-CN',{numeric:true})

export function sortQuickConnect(rows:readonly Profile[], sort:QuickConnectSort=null) {
  // The filtered input already has the favorite/recent ranking. Keep it for ties.
  if (!sort) return rows
  const {column,descending} = sort
  return [...rows].sort((a,b)=>{
    const left = a[column], right = b[column]
    if (column==='group') {
      if (!left?.trim()) return right?.trim() ? 1 : 0
      if (!right?.trim()) return -1
    }
    return (descending ? -1 : 1)*natural.compare(left,right)
  })
}
