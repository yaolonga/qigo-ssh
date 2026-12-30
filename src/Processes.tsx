import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { ProcessRow } from './api'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { defaultSort, formatRss, processColumns, processState } from './processList'
import { filterProcesses, processFilters, type ProcessFilter } from './processFilter'
import { processCsv, processFileName, processPercent } from './processExport'
import { nextSort, sortProcesses, type ProcessColumn, type ProcessSort } from './processSort'
import {
  allProcessResources, filterProcessResources, processIssues, processLevel, processLevels, processThresholds,
  summarizeProcessMetrics, summarizeProcessResources, validProcessRss, type ProcessResourceFilters,
} from './processSummary'
import { formatDiskTotal } from './diskExport'

const labels = {...processColumns,name:'进程名'}
const columns = Object.keys(labels) as ProcessColumn[]
const filters = Object.keys(processFilters) as ProcessFilter[]
const metrics = ['cpu','memory'] as const
const levels = Object.keys(processLevels) as (keyof typeof processLevels)[]
type Resources = ReturnType<typeof summarizeProcessResources>
const selectStyle = {flex:1,minWidth:0,padding:0,height:25,fontSize:11,textOverflow:'ellipsis'}

function levelRanges(metric:keyof typeof processThresholds) {
  const {high,veryHigh} = processThresholds[metric]
  return {normal:'<'+high+'%',high:high+'% 至 <'+veryHigh+'%',veryHigh:'≥'+veryHigh+'%',unknown:'无效值'}
}

const ResourceFilters = memo(function ResourceFilters({summary,value,onChange}:{
  summary:Resources; value:ProcessResourceFilters; onChange:(next:ProcessResourceFilters)=>void
}) {
  const missing = value.user && !summary.users.some(item=>item.user===value.user)
  return <div className="service-filter" style={{margin:'3px 6px 0',gap:4}}>
    <select aria-label="筛选进程用户" title={value.user || '精确匹配快照中的用户'} style={selectStyle}
      value={value.user} onChange={e=>onChange({...value,user:e.target.value})}>
      <option value="">全部用户</option>
      {summary.users.map(({user,count})=><option key={user} value={user}>{user} · {count}</option>)}
      {missing && <option value={value.user}>{value.user} · 0</option>}
    </select>
    {metrics.map(metric=>{
      const label = processColumns[metric]
      const ranges = levelRanges(metric)
      return <select key={metric} aria-label={'筛选'+label+'占用'} value={value[metric]} style={selectStyle}
        title={label+' 高 '+ranges.high+'，很高 '+ranges.veryHigh+'，数量来自完整快照'}
        onChange={e=>onChange({...value,[metric]:e.target.value})}>
        <option value="all">{label} 全部</option>
        {levels.map(level=>(level!=='unknown' || summary[metric].levels.unknown>0 || value[metric]===level) &&
          <option key={level} value={level}>{label} {processLevels[level]} · {ranges[level]} · {summary[metric].levels[level]}</option>)}
      </select>
    })}
  </div>
})

const UserTotals = memo(function UserTotals({users}:{users:Resources['users']}) {
  return <dl aria-label="完整快照按用户汇总" style={{margin:0,maxHeight:160,overflow:'auto'}} tabIndex={0}>
    {users.map(({user,count,cpu,rssKib})=>
      <div key={user} style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) auto',columnGap:6,
        paddingBlock:3,borderTop:'1px solid var(--line)'}}>
        <dt><bdi title={user} style={{maxWidth:'100%',color:'var(--bright)'}}>{user}</bdi></dt>
        <dd style={{margin:0,textAlign:'right'}}>{count} 个进程</dd>
        <dd style={{margin:0}}>CPU {processPercent(cpu)}%</dd>
        <dd style={{margin:0,textAlign:'right'}} title={rssKib+' KiB'}>RSS {formatDiskTotal(rssKib)}</dd>
      </div>)}
  </dl>
})

function ResourceSummary({summary,issues}:{summary:Resources; issues:ReturnType<typeof processIssues>}) {
  return <details className="inventory-summary" style={{position:'sticky',left:0,overflowWrap:'anywhere',fontVariantNumeric:'tabular-nums'}}>
    <summary style={{padding:'4px 6px',gap:4}}>
      <Icon name="down" size={14}/>
      <span style={{flex:1,color:'inherit',fontSize:'inherit'}}>
        完整快照汇总 · {summary.users.length} 用户 · 异常 {issues.all}
        <span className="container-summary" style={{margin:0,justifyContent:'flex-start',columnGap:12}}>
          {metrics.map(metric=><span key={metric}>{processColumns[metric]} ≥{processThresholds[metric].high}%{' '}
            <strong>{summary[metric].levels.high+summary[metric].levels.veryHigh}</strong></span>)}
        </span>
      </span>
    </summary>
    <div style={{padding:'0 8px 6px'}}>
      <div className="container-summary" style={{margin:'0 0 4px',color:issues.all?'var(--amber)':undefined}}>
        <span>僵尸 {issues.zombie}</span><span>停止 {issues.stopped}</span><span>不可中断 {issues.uninterruptible}</span>
      </div>
      {metrics.map(metric=>{
        const {levels:counts,top,topShare} = summary[metric]
        const ranges = levelRanges(metric)
        return <div key={metric} style={{borderTop:'1px solid var(--line)',paddingBlock:4}}>
          <strong style={{color:'var(--'+metric+')'}}>{processColumns[metric]} 占用分级</strong>
          {levels.map(level=>(level!=='unknown' || counts.unknown>0) &&
            <div key={level} className="container-summary" style={{margin:0}}>
              <span>{processLevels[level]} {ranges[level]}</span><span>{counts[level]} 个</span>
            </div>)}
          {top.length>0 && <>
            <strong>前 {top.length} 名合计占 {topShare}%</strong>
            <p>按完整快照中有效的 {processColumns[metric]}% 之和计算</p>
            {top.map(({pid,name,share})=>
              <div key={pid} style={{display:'flex',gap:4}}>
                <bdi title={name} style={{maxWidth:'100%'}}>{name}</bdi>
                <span>PID {pid}</span><span style={{marginLeft:'auto'}}>{share}%</span>
              </div>)}
          </>}
        </div>
      })}
      <strong>按用户汇总 · CPU 合计降序</strong>
      <p>RSS 逐进程相加，共享内存可能重复计入。</p>
      {summary.unknownRss>0 && <p>已排除 {summary.unknownRss} 个无效 RSS 值。</p>}
      <UserTotals users={summary.users}/>
    </div>
  </details>
}

function downloadProcesses(matches:readonly ProcessRow[]) {
  const blob = new Blob(['\uFEFF',processCsv(matches)],{type:'text/csv;charset=utf-8'})
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  try {
    link.href = url
    link.download = processFileName(new Date())
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    window.setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
}

function ProcessLeaders({summary}:{summary:ReturnType<typeof summarizeProcessMetrics>}) {
  // Scroll vertically with the rows, but stay in view when the table scrolls sideways.
  return <div role="group" aria-label="匹配进程占用排名，CPU 为生命周期平均值"
    style={{position:'sticky',left:0,display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))'}}>
    {metrics.map(column=>
      <div className="process-note" key={column} style={{marginInline:6,minWidth:0,overflowWrap:'anywhere'}}>
        <strong style={{color:`var(--${column})`}}>
          匹配{processColumns[column]} {summary[column].top.length ? '前 '+summary[column].top.length : '无有效值'}
        </strong>
        {summary[column].top.map(({pid,name,value})=>
          <div key={pid} style={{display:'flex',flexWrap:'wrap',columnGap:4}}>
            <bdi style={{flex:'1 1 3em',maxWidth:'100%'}} title={name+' · PID '+pid}>{name}</bdi>
            <span style={{marginLeft:'auto'}}>{processPercent(value)}%</span>
          </div>)}
      </div>)}
  </div>
}

export function Processes(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_processes')
  const [query,search] = useState('')
  const [filter,select] = useState<ProcessFilter>('all')
  const [resources,setResources] = useState(allProcessResources)
  const [sort,order] = useState<ProcessSort>(defaultSort)
  const [downloadFailed,setDownloadFailed] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const full = useMemo(()=>summarizeProcessResources(snapshot?.rows ?? []),[snapshot])
  const {counts,matches:searched} = useMemo(()=>filterProcesses(snapshot?.rows ?? [],query,filter),[snapshot,query,filter])
  const filtered = useMemo(()=>filterProcessResources(searched,resources),[searched,resources])
  const leaders = useMemo(()=>filtered.length===counts.all ? full : summarizeProcessMetrics(filtered),[filtered,counts.all,full])
  const matches = useMemo(()=>sortProcesses(filtered,sort),[filtered,sort])
  const activeFilters = query!=='' || filter!=='all' || resources.user!=='' || resources.cpu!=='all' || resources.memory!=='all'
  useEffect(()=>{
    list.current?.scrollTo(0,0)
    setDownloadFailed(false)
  },[query,filter,resources,sort,snapshot])
  if (!props.visible) return null
  function clearFilters() {
    search('')
    select('all')
    setResources(allProcessResources)
    input.current?.focus()
  }
  function download() {
    if (!matches.length) return
    try {
      downloadProcesses(matches)
      setDownloadFailed(false)
    } catch { setDownloadFailed(true) }
  }
  const direction = (column:ProcessColumn)=>column!==sort.column ? undefined : sort.descending ? 'descending' : 'ascending'
  return <section className="processes" aria-label="远程进程状态" aria-busy={busy} style={{lineHeight:1.3}}>
    <div className="metric-heading" style={{height:34,paddingInline:6,gap:3}}>
      <Icon name="cpu" size={17}/><h2>进程快照</h2><small>只读</small>
      <span className="grow"/>
      {snapshot && <Button label="清除全部进程筛选" icon="clear" disabled={!activeFilters} onClick={clearFilters}/>}
      <button type="button" aria-label="导出 CSV" disabled={!matches.length} onClick={download}
        title={matches.length?'导出当前筛选和排序的进程为 CSV':'没有可导出的进程'} style={{paddingInline:2,gap:3}}>
        <Icon name="download" size={14}/>CSV
      </button>
      <Button label="刷新进程状态" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    <p className="process-note" style={{margin:'3px 6px',fontSize:11}} title="多核进程的 CPU 占用可超过 100%">
      CPU% 为进程生命周期平均值，可超 100%。
    </p>
    {(error || downloadFailed) && <div className="warning" role="alert"
      style={{flexShrink:1,overflow:'auto',marginBottom:2,padding:'2px 4px',lineHeight:1.25}}>
      {error && <p>查询失败，{error}{snapshot && '。仍显示上次结果。'}</p>}
      {downloadFailed && <p>无法发起 CSV 下载，请检查浏览器下载设置。</p>}
    </div>}
    {!snapshot && busy && <div className="hint">正在读取进程列表…</div>}
    {snapshot && <>
      <div className="service-filter snapshot-tools" style={{margin:'0 6px',gap:5}}>
        <label className="search" style={{paddingInline:4,gap:4,height:27}}>
          <Icon name="search" size={14}/>
          <input ref={input} type="search" aria-label="搜索进程名、用户或 PID" placeholder="名称/用户/PID"
            autoComplete="off" spellCheck={false} maxLength={256} value={query} onChange={e=>search(e.target.value)}/>
        </label>
        <select aria-label="筛选进程状态" title="按 STAT 首字符筛选，数量来自完整快照" value={filter}
          style={{padding:'0 2px',alignSelf:'stretch',maxWidth:'50%'}} onChange={e=>select(e.target.value as ProcessFilter)}>
          {filters.map(key=><option key={key} value={key}>{processFilters[key]} {counts[key]}</option>)}
        </select>
      </div>
      <ResourceFilters summary={full} value={resources} onChange={setResources}/>
      <div className="process-tools" style={{flexWrap:'nowrap',margin:'4px 6px'}}>
        <span role="status" style={{fontSize:11,lineHeight:1.2,textWrap:'balance',overflowWrap:'anywhere'}}>显示 {matches.length} / 共 {counts.all} 个进程</span>
        <div role="group" aria-label="进程排序" style={{flexShrink:0,gap:2}}>
          {columns.map(column=>{
            const active = sort.column===column
            const next = nextSort(sort,column)
            return <button type="button" key={column} aria-pressed={active} data-sort={column}
              aria-label={labels[column]+(active ? (sort.descending?'降序':'升序') : '')} disabled={!matches.length}
              title={'按'+labels[column]+(next.descending?'降序':'升序')+'排列'} style={{paddingInline:3,fontSize:11}}
              onClick={()=>order(next)}>{labels[column]}{active && (sort.descending?' ↓':' ↑')}</button>
          })}
        </div>
      </div>
      <div className="process-list" ref={list} role="region" aria-label="进程列表" tabIndex={0}>
        {!matches.length && <div className="hint" style={{padding:6}}>
          {counts.all?'没有匹配的进程':'暂无进程'}，无法导出 CSV
          {activeFilters && <button type="button" className="reset-filters"
            title="清除搜索词、状态、用户和占用筛选" onClick={clearFilters}>清除筛选</button>}
        </div>}
        <ResourceSummary summary={full} issues={processIssues(counts)}/>
        {matches.length>0 && <>
          <ProcessLeaders summary={leaders}/>
          <table aria-label="进程快照">
            <thead><tr>
              <th aria-sort={direction('pid')}>PID</th><th>父 PID</th><th>用户</th>
              <th aria-sort={direction('cpu')}>CPU%</th><th aria-sort={direction('memory')}>内存%</th>
              <th title="常驻内存">RSS</th><th>状态</th><th title="[[天-]时:]分:秒">运行时长</th>
              <th aria-sort={direction('name')} title="仅显示 comm">进程名</th>
            </tr></thead>
            <tbody>{matches.map(row=><tr key={row.pid}>
              <td>{row.pid}</td><td>{row.ppid}</td><td><bdi title={row.user}>{row.user}</bdi></td>
              <td className="process-cpu">{processLevel('cpu',row.cpu)==='unknown'?'—':processPercent(row.cpu)}</td>
              <td>{processLevel('memory',row.memory)==='unknown'?'—':processPercent(row.memory)}</td>
              {validProcessRss(row.rssKib) ? <td title={row.rssKib+' KiB'}>{formatRss(row.rssKib)}</td> : <td>—</td>}
              <td>{row.stat} <span>{processState(row.stat)}</span></td><td>{row.elapsed}</td>
              <td><bdi title={row.name}>{row.name}</bdi></td>
            </tr>)}</tbody>
          </table>
        </>}
      </div>
      <SnapshotTime time={snapshot.time} busy={busy}/>
    </>}
  </section>
}
