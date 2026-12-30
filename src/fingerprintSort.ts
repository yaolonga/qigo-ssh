import type { fingerprintList } from './fingerprintList'

export const fingerprintColumns = {name:'连接名',address:'登录地址',status:'固定状态'}
export type FingerprintColumn = keyof typeof fingerprintColumns
export type FingerprintSort = {column:FingerprintColumn; descending:boolean} | null
type FingerprintRow = ReturnType<typeof fingerprintList>['matches'][number]

export function nextFingerprintSort(current:FingerprintSort, column:FingerprintColumn) {
  return {column,descending:current?.column===column && !current.descending}
}

// Compare the displayed login address intact, including brackets and numeric ports.
const natural = new Intl.Collator('zh-CN',{numeric:true})

function statusRank({fixed,profile}:FingerprintRow) {
  // Use the panel's pin check. An unrecognized result stays last in either direction.
  if (fixed===true) return 0
  if (fixed===false) return profile.fingerprint==null ? 1 : 2
  return null
}

export function sortFingerprints(rows:readonly FingerprintRow[], sort:FingerprintSort) {
  if (!sort) return rows
  const direction = sort.descending ? -1 : 1
  return [...rows].sort((a,b)=>{
    const byName = natural.compare(a.profile.name,b.profile.name)
    if (sort.column==='name') return direction*byName
    if (sort.column==='address') return direction*natural.compare(a.address,b.address) || byName
    const left = statusRank(a)
    const right = statusRank(b)
    if (left===right) return byName
    if (left===null) return 1
    if (right===null) return -1
    return direction*(left-right)
  })
}
