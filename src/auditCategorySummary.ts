import { auditCategories, type AuditEvent } from './api'
import { auditCategory, auditResult, auditSource } from './auditFilter'

export type AuditGroup = {by:'category'|'source'; name:string}

// Only fixed display labels can become group names, including for older logs.
function categoryName(event:AuditEvent) {
  return typeof event.category === 'string' ? auditCategory(event,auditCategories) : '其他'
}

function groups(names:string[]) {
  return new Map(names.map(name=>[name,{name,total:0,success:0,failed:0,cancelled:0,invalid:0}]))
}

function withRates(counts:ReturnType<typeof groups>) {
  return Array.from(counts.values(),row=>({
    ...row,successRate:row.total ? Math.round(row.success*100/row.total) : 0,
  }))
}

/** Count the complete snapshot once, without collecting event text or targets. */
export function auditCategorySummary(events:readonly AuditEvent[]) {
  const byCategory = groups([...Object.values(auditCategories),'其他'])
  const bySource = groups(['桌面端','MCP'])
  for (const event of events) {
    const result = auditResult(event)==='取消' ? 'cancelled'
      : event.success===true ? 'success' : event.success===false ? 'failed' : 'invalid'
    const category = byCategory.get(categoryName(event))!
    const source = bySource.get(auditSource(event))!
    category.total++
    category[result]++
    source.total++
    source[result]++
  }
  const categories = withRates(byCategory)
  // Stable ties follow the category menu, with the catch-all group last.
  const topFailures = categories.filter(row=>row.failed>0).sort((a,b)=>b.failed-a.failed).slice(0,3)
  return {categories,sources:withRates(bySource),topFailures}
}

/** Apply the selected summary row to the six existing filters' matches, before sorting. */
export function filterAuditGroup(matches:readonly AuditEvent[], group:AuditGroup|null) {
  if (!group) return matches
  const nameOf = group.by==='category' ? categoryName : auditSource
  return matches.filter(event=>nameOf(event)===group.name)
}
