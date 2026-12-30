import type { sshConfigSummary } from './sshConfigSummary'

export const sshConfigColumns = {
  name:{label:'别名',hint:'使用预览中的最终名称，含自动重命名后缀'},
  host:{label:'主机',hint:'只比较主机地址，不含端口和用户名'},
  status:{label:'状态',hint:'升序为可导入、冲突、其他受阻、未勾选'},
}
export type SshConfigColumn = keyof typeof sshConfigColumns
export type SshConfigSort = {column:SshConfigColumn; descending:boolean} | null
type Match = ReturnType<typeof sshConfigSummary>['matches'][number]

export function nextSort(current:SshConfigSort, column:SshConfigColumn) {
  return {column,descending:current?.column===column && !current.descending}
}

const natural = new Intl.Collator('zh-CN',{numeric:true,sensitivity:'accent'})
const statuses:Match['status'][] = ['ready','conflict','blocked','unselected']

function sortValue({row,status}:Match, column:SshConfigColumn) {
  if (column==='status') {
    const rank = statuses.indexOf(status)
    return rank<0 ? null : rank
  }
  const value = row[column]
  return typeof value==='string' && value.trim() ? value : null
}

export function sortSshConfig(matches:readonly Match[], sort:SshConfigSort=null) {
  if (!sort) return matches
  const {column,descending} = sort
  // Stable ties keep preview order. Keep each match intact for selection by original index.
  return [...matches].sort((a,b)=>{
    const left = sortValue(a,column)
    const right = sortValue(b,column)
    if (left===right) return 0
    if (left===null) return 1
    if (right===null) return -1
    const order = typeof left==='string' && typeof right==='string'
      ? natural.compare(left,right) : left<right ? -1 : 1
    return descending ? -order : order
  })
}
