import type { Service } from './api'
import type { serviceList } from './serviceList'

// serviceList counts every unit before applying the search and status filters.
export function serviceSummary(counts:ReturnType<typeof serviceList>['counts']) {
  const failedPercent = counts.all ? Math.round(100 * counts.failed / counts.all) : 0
  return {...counts,failedPercent}
}

function csvCell(text:string) {
  // A spreadsheet can still interpret a quoted CSV field as a formula.
  if (/^[\s\p{Cf}]*[=+@＝＋＠－-]/u.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text
  return /[",\r\n]/.test(text) ? '"'+text.replaceAll('"','""')+'"' : text
}

export function serviceCsv(matches:readonly Service[]) {
  const lines = ['单元名,加载状态,活动状态,子状态,描述']
  for (const {name,load,active,sub,description} of matches) {
    lines.push([name,load,active,sub,description].map(csvCell).join(','))
  }
  return lines.join('\r\n')+'\r\n'
}

export function serviceFileName(now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `harbor-services-${date}.csv`
}
