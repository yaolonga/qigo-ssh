import type { Transfer } from './api'

export const transferColumns = {
  name:{label:'文件名',hint:'以源文件名为准'},
  total:{label:'总大小',hint:'大小未知或为零的任务始终排在最后'},
  percent:{label:'进度',hint:'按显示的百分比比较，未知进度始终排在最后'},
  phase:{label:'状态',hint:'升序依次为传输中、等待、已完成、失败、已取消，同名冲突归入等待'},
}
export type TransferColumn = keyof typeof transferColumns
export type TransferSort = {column:TransferColumn; descending:boolean} | null

const phaseRank:Record<Transfer['phase'],number> = {running:0,waiting:1,completed:2,failed:3,cancelled:4}

export function nextSort(current:TransferSort, column:TransferColumn) {
  return {column,descending:current?.column===column && !current.descending}
}

type SortValue = string | number | null
function sortValue(row:Transfer, column:TransferColumn):SortValue {
  if (column==='name') return row.name
  if (column==='phase') return phaseRank[row.conflict ? 'waiting' : row.phase]
  const value = row.progress[column]
  if (value==null || !Number.isFinite(value)) return null
  if (column==='total') return value>0 ? value : null
  // Keep the meter's 99% cap and explicit 0% or 100% for empty files.
  return value>=0 && value<=100 ? value : null
}

function compare(a:SortValue, b:SortValue, descending=false) {
  if (a===b) return 0
  if (a===null) return 1
  if (b===null) return -1
  const order = a<b ? -1 : 1
  return descending ? -order : order
}

export function sortTransfers(rows:readonly Transfer[], sort:TransferSort=null) {
  if (!sort) return rows
  const {column,descending} = sort
  return [...rows].sort((a,b)=>
    compare(sortValue(a,column),sortValue(b,column),descending) || compare(a.name,b.name) || compare(a.id,b.id))
}
