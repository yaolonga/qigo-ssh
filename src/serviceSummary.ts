import type { Service } from './api'
import type { serviceList } from './serviceList'

export const serviceIssues = {
  failed:'失败', masked:'已屏蔽', 'not-found':'未找到', error:'加载错误', 'bad-setting':'配置错误',
}
type ServiceIssue = keyof typeof serviceIssues
type Combination = Pick<Service,'load'|'active'>
export type ServiceSelection = 'all'|'abnormal'|ServiceIssue|Combination

// Use the same full-snapshot counts as the existing failed percentage.
export function runningPercent({all,running}:ReturnType<typeof serviceList>['counts']) {
  return all ? Math.round(100 * running / all) : 0
}

// Keep the two raw fields distinct, even for unfamiliar states. Row positions
// and occurrence counts can change when a snapshot is refreshed.
export function serviceSelectionKey(value:ServiceSelection) {
  return typeof value==='string' ? value : JSON.stringify([value.load,value.active])
}

function serviceProblems({load,active}:Service) {
  const problems:ServiceIssue[] = []
  if (active==='failed') problems.push('failed')
  if (load==='masked' || load==='not-found' || load==='error' || load==='bad-setting') problems.push(load)
  return problems
}

export function serviceCombinationSummary(rows:readonly Service[]) {
  const pairs = new Map<string,Combination & {count:number}>()
  const issues = {abnormal:0,failed:0,masked:0,'not-found':0,error:0,'bad-setting':0}
  for (const row of rows) {
    const key = serviceSelectionKey(row)
    const pair = pairs.get(key)
    if (pair) pair.count++
    else pairs.set(key,{load:row.load,active:row.active,count:1})

    // A failed unit may also have a load error. Count it once in the union.
    const problems = serviceProblems(row)
    if (problems.length) issues.abnormal++
    for (const problem of problems) issues[problem]++
  }
  return {combinations:[...pairs.values()],issues}
}

// Apply to serviceList's keyword and status matches, before sortServices.
export function filterServiceCombination(matches:readonly Service[], selection:ServiceSelection) {
  if (selection==='all') return matches
  if (typeof selection!=='string') {
    return matches.filter(row=>row.load===selection.load && row.active===selection.active)
  }
  return matches.filter(row=>{
    const problems = serviceProblems(row)
    return selection==='abnormal' ? problems.length>0 : problems.includes(selection)
  })
}
