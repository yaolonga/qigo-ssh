import type { ProcessRow } from './api'
import type { filterProcesses } from './processFilter'
import { sortProcesses } from './processSort'

export const processLevels = {normal:'常规',high:'高',veryHigh:'很高',unknown:'未知'}
export const processThresholds = {
  cpu:{high:50,veryHigh:100,max:99_999_999.9},
  memory:{high:10,veryHigh:25,max:100},
}
type Metric = keyof typeof processThresholds
type Level = keyof typeof processLevels
export type ProcessResourceFilters = {user:string; cpu:Level|'all'; memory:Level|'all'}
export const allProcessResources:ProcessResourceFilters = {user:'',cpu:'all',memory:'all'}

export function processLevel(metric:Metric, value:number):Level {
  const {high,veryHigh,max} = processThresholds[metric]
  if (!Number.isFinite(value) || value<0 || value>max) return 'unknown'
  return value>=veryHigh ? 'veryHigh' : value>=high ? 'high' : 'normal'
}

export function validProcessRss(kib:number) {
  return Number.isSafeInteger(kib) && kib>=0
}

// These counts already cover the whole snapshot, even with a query or STAT filter.
export function processIssues({zombie,stopped,uninterruptible}:ReturnType<typeof filterProcesses>['counts']) {
  return {zombie,stopped,uninterruptible,all:zombie+stopped+uninterruptible}
}

// ps emits tenths of a percent. Adding them as integers keeps half-way
// ratios exact even for a snapshot full of small values such as 0.1%.
const tenths = (value:number)=>Math.round(value*10)

function metricSummary(rows:readonly ProcessRow[], metric:Metric) {
  const levels = {normal:0,high:0,veryHigh:0,unknown:0}
  let total = 0
  const valid = rows.filter(row=>{
    const level = processLevel(metric,row[metric])
    levels[level]++
    if (level==='unknown') return false
    total += tenths(row[metric])
    return true
  })
  const share = (value:number)=>total ? Math.round(1000*value/total)/10 : 0
  // Keep the same RSS and PID tie breakers as the table. Compute the combined
  // share before rounding so three individually rounded shares need not add up.
  const top = sortProcesses(valid,{column:metric,descending:true}).slice(0,3)
  return {
    levels,
    top:top.map(row=>({pid:row.pid,name:row.name,value:row[metric],share:share(tenths(row[metric]))})),
    topShare:share(top.reduce((sum,row)=>sum+tenths(row[metric]),0)),
  }
}

export function summarizeProcessMetrics(rows:readonly ProcessRow[]) {
  return {cpu:metricSummary(rows,'cpu'),memory:metricSummary(rows,'memory')}
}

type UserUsage = {count:number; cpuTenths:number; rssKib:bigint}

export function summarizeProcessResources(rows:readonly ProcessRow[]) {
  const users = new Map<string,UserUsage>()
  let unknownRss = 0
  for (const {user,cpu,rssKib} of rows) {
    const usage = users.get(user) ?? {count:0,cpuTenths:0,rssKib:0n}
    usage.count++
    if (processLevel('cpu',cpu)!=='unknown') usage.cpuTenths += tenths(cpu)
    // Each RSS may be a safe integer while the per-user total is not.
    if (validProcessRss(rssKib)) usage.rssKib += BigInt(rssKib)
    else unknownRss++
    users.set(user,usage)
  }
  const totals = Array.from(users,([user,{count,cpuTenths,rssKib}])=>({user,count,cpu:cpuTenths/10,rssKib}))
  return {
    users:totals.sort((a,b)=>b.cpu-a.cpu || b.count-a.count),unknownRss,
    ...summarizeProcessMetrics(rows),
  }
}

// Apply to filterProcesses' search and status matches. The empty user option
// cannot collide with a ps username, including the literal username "all".
export function filterProcessResources(matches:readonly ProcessRow[], {user,cpu,memory}:ProcessResourceFilters) {
  if (!user && cpu==='all' && memory==='all') return matches
  return matches.filter(row=>
    (!user || row.user===user) &&
    (cpu==='all' || processLevel('cpu',row.cpu)===cpu) &&
    (memory==='all' || processLevel('memory',row.memory)===memory))
}
