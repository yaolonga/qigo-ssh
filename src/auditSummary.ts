import type { AuditEvent, auditCategories } from './api'
import { auditCategory, auditResult, auditSource } from './auditFilter'

export function auditSummary(events:readonly AuditEvent[], labels:typeof auditCategories) {
  const total = events.length
  let success = 0, failed = 0, cancelled = 0
  const sources = new Map([['桌面端',0],['MCP',0]])
  const categories = new Map(Object.values(labels).map(label=>[label,0]))
  for (const event of events) {
    // Cancelled transfers belong to neither result filter, even when success is false.
    if (auditResult(event)==='取消') cancelled++
    else if (event.success) success++
    else failed++
    const source = auditSource(event)
    const category = auditCategory(event,labels)
    sources.set(source,(sources.get(source) ?? 0)+1)
    categories.set(category,(categories.get(category) ?? 0)+1)
  }

  const share = (count:number)=>({count,percent:total ? Math.round(count*100/total) : 0})
  const groups = (counts:Map<string,number>)=>Array.from(counts,([name,count])=>({name,...share(count)}))
  return {
    total,success:share(success),failed:share(failed),cancelled:share(cancelled),
    sources:groups(sources),categories:groups(categories),
  }
}

function csvCell(value:string | number) {
  let text = String(value)
  if (/^[\s\p{Cf}\p{Cc}]*[=+@＝＋＠－\t\r\n-]/u.test(text)) text = "'"+text
  return /[",\r\n]/.test(text) ? '"'+text.replaceAll('"','""')+'"' : text
}

// Accept only aggregates. Never copy event fields or snapshot metadata into the CSV.
export function auditSummaryCsv(summary:ReturnType<typeof auditSummary>) {
  const lines = ['维度,名称,数量,占比']
  if (summary.total) {
    function add(dimension:string, name:string, {count,percent}:typeof summary.success) {
      lines.push([dimension,name,count,percent+'%'].map(csvCell).join(','))
    }
    add('总览','总计',{count:summary.total,percent:100})
    add('结果','成功',summary.success)
    add('结果','失败',summary.failed)
    if (summary.cancelled.count) add('结果','取消',summary.cancelled)
    for (const group of summary.sources) add('来源',group.name,group)
    for (const group of summary.categories) add('类别',group.name,group)
  }
  return lines.join('\r\n')+'\r\n'
}

export function auditSummaryFileName(now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `harbor-audit-summary-${date}.csv`
}
