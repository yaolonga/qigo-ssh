import type { ProcessRow } from './api'
import { formatRss, processList, processState } from './processList'

export const processPercent = (value:number) => value.toFixed(1)

export function processSummary(matches:ProcessRow[]) {
  // Reuse the table's tie breakers without changing the user's sort order.
  const top = (column:'cpu'|'memory') => processList(matches,'',{column,descending:true})
    .slice(0,3).map(row=>({pid:row.pid,name:row.name,value:processPercent(row[column])+'%'}))
  return {count:matches.length,cpu:top('cpu'),memory:top('memory')}
}

function csvCell(value:string|number) {
  let text = String(value)
  // Quoting alone still lets a spreadsheet evaluate a formula after parsing CSV.
  if (/^[\s\p{Cf}]*[=+@＝＋＠－-]/u.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text
  return /[",\r\n]/.test(text) ? '"'+text.replaceAll('"','""')+'"' : text
}

export function processCsv(matches:readonly ProcessRow[]) {
  const lines = ['PID,父 PID,用户,CPU%,内存%,RSS,状态,运行时长,进程名']
  for (const row of matches) {
    lines.push([
      row.pid,row.ppid,row.user,processPercent(row.cpu),processPercent(row.memory),
      formatRss(row.rssKib),row.stat+' '+processState(row.stat),row.elapsed,row.name,
    ].map(csvCell).join(','))
  }
  return lines.join('\r\n')+'\r\n'
}

export function processFileName(now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `harbor-processes-${date}.csv`
}
