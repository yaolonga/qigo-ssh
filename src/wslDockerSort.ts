import type { WslContainer } from './api'

export const wslContainerColumns = {name:'名称',image:'镜像',state:'状态'}
export type WslContainerColumn = keyof typeof wslContainerColumns
export type WslContainerSort = {column:WslContainerColumn; descending:boolean} | null

export function nextWslContainerSort(current:WslContainerSort, column:WslContainerColumn) {
  return {column,descending:current?.column===column && !current.descending}
}

const natural = new Intl.Collator('en',{numeric:true,sensitivity:'base'})
// Keep the same state priority as the remote Docker panel.
const states = ['running','restarting','paused','created','exited','removing','dead']

function stateRank(state:string, direction:number) {
  const rank = states.indexOf(state)
  return rank<0 ? states.length : direction*rank
}

export function sortWslContainers(matches:readonly WslContainer[], sort:WslContainerSort=null) {
  if (!sort) return matches
  const {column,descending} = sort
  const direction = descending ? -1 : 1
  // Stable ties keep matchingContainers' running-first, natural name and full ID order.
  return [...matches].sort((a,b)=>{
    const left = a[column], right = b[column]
    if (left===right) return 0
    if (!left?.trim()) return right?.trim() ? 1 : 0
    if (!right?.trim()) return -1
    if (column==='state') {
      // Unknown nonempty states sort naturally after the known states.
      const priority = stateRank(left,direction)-stateRank(right,direction)
      if (priority) return priority
    }
    return direction*natural.compare(left,right)
  })
}
