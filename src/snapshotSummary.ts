import { snapshotAge } from './snapshotAge'

// The six list commands share useSessionSnapshot. Journal entries and host
// samples have independent lifetimes and are not required for completeness.
const names = {
  list_services:'系统服务',
  list_processes:'进程状态',
  list_containers:'容器',
  list_ports:'端口',
  list_filesystems:'磁盘',
  list_interfaces:'网络',
}
export type SnapshotCommand = keyof typeof names
const commands = Object.keys(names) as SnapshotCommand[]

// Only retain metadata. A successful empty list has count 0, unlike an
// unopened panel or a failed initial request, which has no count.
export type SnapshotBlock = {count?:number; time?:Date; busy?:boolean; failed?:boolean}
export type SnapshotBlocks = Partial<Record<SnapshotCommand,SnapshotBlock>>

const grades = {fresh:'新鲜',normal:'一般',stale:'陈旧',unknown:'时间未知'}

export function snapshotSummary(blocks:SnapshotBlocks, now:Date) {
  const freshness = {fresh:0,normal:0,stale:0,unknown:0}
  const missing:string[] = []
  const issues:string[] = []
  let withData = 0
  const sections = commands.map(command=>{
    const name = names[command]
    const {count,time,busy,failed} = blocks[command] ?? {}
    if (count===undefined) {
      missing.push(name)
      if (failed) issues.push(name+'（读取失败）')
      const detail = failed ? '读取失败' : busy ? '正在读取' : '未读取'
      return {command,name,count,grade:null,detail}
    }

    if (count>0) withData++
    const age = time && snapshotAge(time,now)
    const grade = age?.freshness ?? 'unknown'
    freshness[grade]++
    const reasons = []
    if (failed) reasons.push('刷新失败')
    if (grade==='stale' || grade==='unknown') reasons.push(grades[grade])
    if (reasons.length) issues.push(name+'（'+reasons.join('、')+'）')
    const state = failed ? ' · 刷新失败，保留上次结果' : busy ? ' · 正在刷新' : ''
    const detail = count+' 条 · '+grades[grade]+(age ? '（'+age.label+'）' : '')+state
    return {command,name,count,grade,detail}
  })
  const total = sections.length
  const received = total-missing.length
  const asOf = Number.isFinite(now.getTime()) ? now.toISOString() : null
  return {asOf,sections,total,received,withData,empty:received-withData,freshness,missing,issues}
}

export function snapshotSummaryText(summary:ReturnType<typeof snapshotSummary>) {
  const {sections,total,received,withData,empty,freshness,missing,issues} = summary
  return [
    '会话快照汇总',
    '汇总时间：'+(summary.asOf ?? '未知'),
    `已获取 ${received}/${total} · 有数据 ${withData} · 空列表 ${empty}`,
    `新鲜 ${freshness.fresh} · 一般 ${freshness.normal} · 陈旧 ${freshness.stale} · 时间未知 ${freshness.unknown}`,
    ...sections.map(({name,detail})=>name+'：'+detail),
    '缺失区块：'+(missing.join('、') || '无'),
    '异常区块：'+(issues.join('、') || '无'),
  ].join('\n')
}
