import type { Service } from './api'
import type { serviceState } from './serviceList'

export const serviceColumns = {name:'单元名',state:'状态'}
export type ServiceColumn = keyof typeof serviceColumns
export type ServiceSort = {column:ServiceColumn; descending:boolean} | null

export function nextServiceSort(current:ServiceSort, column:ServiceColumn) {
  return {column,descending:current?.column===column && !current.descending}
}

const natural = new Intl.Collator('en',{numeric:true,sensitivity:'accent'})
const stateRank:Record<ReturnType<typeof serviceState>,number> = {failed:0,stopped:1,running:2,other:3}
const knownOther = new Set(['active','activating','deactivating','reloading'])

export function sortServices(matches:readonly Service[], sort:ServiceSort, classify:typeof serviceState) {
  if (!sort) return matches
  const direction = sort.descending ? -1 : 1
  function rank(unit:Service) {
    const state = classify(unit)
    // The "other" filter also includes unrecognized active states. Keep those last both ways.
    if (state==='other' && !knownOther.has(unit.active)) return 4
    return direction*stateRank[state]
  }
  return [...matches].sort((a,b)=>{
    const byName = natural.compare(a.name,b.name)
    const primary = sort.column==='state' ? rank(a)-rank(b) : direction*byName
    // Unit names are unique even when the collator ignores case or leading zeroes.
    return primary || byName || (a.name<b.name ? -1 : a.name>b.name ? 1 : 0)
  })
}
