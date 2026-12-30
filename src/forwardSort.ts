import type { ForwardRule, ForwardStatus } from './api'

export type ForwardColumn = 'name' | 'type' | 'phase'
export type ForwardSort = {column:ForwardColumn; descending:boolean} | null

export function nextForwardSort(current:ForwardSort, column:ForwardColumn) {
  return {column,descending:current?.column===column && !current.descending}
}

const types:ForwardRule['type'][] = ['local','remote','dynamic']
const phases:ForwardStatus['phase'][] = ['running','starting','stopped','error']
type Statuses = ReadonlyMap<string,ForwardStatus> | undefined

function rank(rule:ForwardRule, column:'type' | 'phase', statuses:Statuses) {
  if (column==='type') return types.indexOf(rule.type)
  // Only a successful snapshot can tell us that an absent rule is stopped.
  if (!statuses) return -1
  const status = statuses.get(rule.id)
  return phases.indexOf(status ? status.phase : 'stopped')
}

function compare(a:string, b:string) {
  return a<b ? -1 : a>b ? 1 : 0
}

export function sortForwards(rules:readonly ForwardRule[], statuses:Statuses, sort:ForwardSort=null) {
  if (!sort) return rules
  const {column,descending} = sort
  const direction = descending ? -1 : 1
  return [...rules].sort((a,b)=>{
    if (column!=='name') {
      const left = rank(a,column,statuses)
      const right = rank(b,column,statuses)
      if (left!==right) {
        if (left<0) return 1
        if (right<0) return -1
        return direction*(left-right)
      }
    }
    const byName = compare(a.name,b.name)
    return (column==='name' ? direction*byName : byName) || compare(a.id,b.id)
  })
}
