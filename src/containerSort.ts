import type { ContainerRow } from './api'

export const containerColumns = {name:'名称',image:'镜像',state:'状态'}
export type ContainerColumn = keyof typeof containerColumns
export type ContainerSort = {column:ContainerColumn; descending:boolean} | null

export function nextSort(current:ContainerSort, column:ContainerColumn) {
  return {column,descending:current?.column===column && !current.descending}
}

const natural = new Intl.Collator('en',{numeric:true,sensitivity:'accent'})
const states = ['running','restarting','paused','created','exited','removing','dead']

function stateRank(state:string, descending:boolean) {
  const rank = states.indexOf(state)
  if (rank<0) return states.length // Unknown states stay last in both directions.
  return descending ? -rank : rank
}

export function sortContainers(matches:readonly ContainerRow[], sort:ContainerSort) {
  // containerList already applied the original running-first, lexical name order.
  if (!sort) return matches
  const {column,descending} = sort
  return [...matches].sort((a,b)=>{
    const primary = column==='state'
      ? stateRank(a.state,descending)-stateRank(b.state,descending)
      : (descending ? -1 : 1)*natural.compare(a[column],b[column])
    return primary || natural.compare(a.name,b.name) || (a.id<b.id ? -1 : a.id>b.id ? 1 : 0)
  })
}
