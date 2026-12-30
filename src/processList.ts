import type { ProcessRow } from './api'

export const processColumns = {cpu:'CPU',memory:'内存',pid:'PID'}
export type ProcessColumn = keyof typeof processColumns
export type ProcessSort = {column:ProcessColumn; descending:boolean}
export const defaultSort:ProcessSort = {column:'cpu',descending:true}

export function nextSort(current:ProcessSort, column:ProcessColumn):ProcessSort {
  return {column,descending:current.column===column ? !current.descending : column!=='pid'}
}

export function processList(rows:ProcessRow[], query:string, {column,descending}:ProcessSort) {
  const needle = query.trim().toLowerCase()
  const matches = rows.filter(row=>!needle || row.name.toLowerCase().includes(needle) ||
    row.user.toLowerCase().includes(needle) || String(row.pid).includes(needle))
  // Sort a copy. ps rounds percentages, so break memory ties by exact RSS.
  return matches.sort((a,b)=>{
    const delta = a[column]-b[column] || (column==='memory' ? a.rssKib-b.rssKib : 0)
    return (descending ? -delta : delta) || a.pid-b.pid
  })
}

export function formatRss(kib:number) {
  if (kib===0) return '0 MiB'
  if (kib<0.1*1024) return '<0.1 MiB'
  return (kib/1024).toFixed(1)+' MiB'
}

const states:Record<string,string> = {
  R:'运行或就绪', S:'睡眠', D:'不可中断睡眠', I:'空闲', T:'已暂停', t:'跟踪暂停',
  Z:'僵尸', X:'已终止', x:'已终止', K:'可终止等待', W:'唤醒或换页', P:'已停驻',
}

export function processState(stat:string) {
  return states[stat[0]] ?? '未知状态'
}
