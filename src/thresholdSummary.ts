import { metrics, type Thresholds } from './api'

const format = 'harbor-metric-thresholds'

export function validThresholdPercent(percent:number) {
  return Number.isInteger(percent) && percent>=1 && percent<=100
}

// Read only the known metrics and their two scalar fields, including disabled limits.
function limits(draft:Thresholds) {
  return metrics.map(metric=>{
    const {enabled,percent} = draft[metric]
    const valid = typeof enabled==='boolean' && validThresholdPercent(percent)
    return {metric,enabled,percent,valid}
  })
}

export function thresholdSummary(draft:Thresholds) {
  const all = limits(draft)
  const active = all.filter(limit=>limit.enabled)
  const invalid = all.filter(limit=>!limit.valid).map(limit=>limit.metric)
  const values = active.map(limit=>limit.percent)
  const comparable = active.length>0 && active.every(limit=>limit.valid)
  const extreme = (percent:number)=>({
    percent,metrics:active.filter(limit=>limit.percent===percent).map(limit=>limit.metric),
  })
  return {
    total:all.length,enabled:active.length,disabled:all.length-active.length,invalid,
    min:comparable ? extreme(Math.min(...values)) : null,
    max:comparable ? extreme(Math.max(...values)) : null,
  }
}

export function serializeThresholds(draft:Thresholds,now:Date) {
  const thresholds = Object.fromEntries(limits(draft).map(({metric,enabled,percent,valid})=>{
    if (!valid) throw Error('告警阈值配置无效')
    return [metric,{enabled,percent}]
  }))
  return JSON.stringify({format,version:1,exportedAt:now.toISOString(),thresholds},null,2)
}

export function thresholdFileName(now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `${format}-${date}.json`
}
