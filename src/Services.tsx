import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { journalLimits, type JournalEntry, type JournalLimit } from './api'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { Button, Icon } from './Icon'
import { journalError, journalLines, serviceFilters, serviceList, serviceState, supportsJournal, type ServiceFilter } from './serviceList'
import { nextServiceSort, serviceColumns, sortServices, type ServiceColumn, type ServiceSort } from './serviceSort'
import { serviceCsv, serviceFileName, serviceSummary } from './serviceExport'
import {
  filterServiceCombination, runningPercent, serviceCombinationSummary, serviceIssues, serviceSelectionKey, type ServiceSelection,
} from './serviceSummary'
import { journalCsv, journalFileName, journalSummary, journalText, type JournalFormat } from './journalExport'
import { filterJournalLines, journalLevelCounts, journalLevelLabels, journalLevels, type JournalLevel } from './journalFilter'

const columns = Object.keys(serviceColumns) as ServiceColumn[]
const issueKeys = Object.keys(serviceIssues) as (keyof typeof serviceIssues)[]

const CombinationFilter = memo(function CombinationFilter({summary,value,onChange}:{
  summary:ReturnType<typeof serviceCombinationSummary>
  value:ServiceSelection
  onChange:(value:ServiceSelection)=>void
}) {
  const {combinations,issues} = summary
  const selected = serviceSelectionKey(value)
  // A refresh can remove the selected pair. Keep a zero-count option so
  // the dropdown never shows "all" while the list and CSV are empty.
  const missing = typeof value==='object' && !combinations.some(pair=>pair.load===value.load && pair.active===value.active)
  function choose(key:string) {
    const options = ['all','abnormal',...issueKeys,...combinations] as const
    const match = options.find(item=>serviceSelectionKey(item)===key)
    if (match) onChange(match)
  }
  return <div className="service-filter" style={{margin:'3px 6px 0'}}>
    <select aria-label="筛选服务状态组合或异常"
      title={(typeof value==='object' ? value.load+' × '+value.active : '加载状态 × 活动状态')+'，计数取完整快照。异常分类可重叠。'}
      style={{width:'100%',minWidth:0,height:24,padding:'0 3px',textOverflow:'ellipsis'}}
      value={selected} onChange={e=>choose(e.target.value)}>
      <option value="all">加载 × 活动 · 全部 {combinations.length} 种组合</option>
      <optgroup label="异常服务">
        <option value="abnormal">全部异常 · {issues.abnormal} 项</option>
        {issueKeys.map(key=><option key={key} value={key}>{serviceIssues[key]} {key} · {issues[key]} 项</option>)}
      </optgroup>
      <optgroup label="加载状态 × 活动状态">
        {combinations.map(pair=>{
          const key = serviceSelectionKey(pair)
          return <option key={key} value={key}>{pair.load} × {pair.active} · {pair.count} 项</option>
        })}
        {missing && <option value={selected}>{value.load} × {value.active} · 0 项</option>}
      </optgroup>
    </select>
  </div>
})

function downloadFile(name:string, content:string) {
  const blob = name.endsWith('.csv')
    ? new Blob(['\uFEFF',content],{type:'text/csv;charset=utf-8'})
    : new Blob([content],{type:'text/plain;charset=utf-8'})
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  try {
    link.href = url
    link.download = name
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    window.setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
}

export function Services(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_services')
  const [query,search] = useState('')
  const [filter,select] = useState<ServiceFilter>('all')
  const [selection,setSelection] = useState<ServiceSelection>('all')
  const [sort,order] = useState<ServiceSort>(null)
  const [selected,showJournal] = useState('')
  const [downloadFailed,setDownloadFailed] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  useEffect(()=>{
    list.current?.scrollTo(0,0)
    setDownloadFailed(false)
  },[filter,query,selection,sort,snapshot])
  const statusSummary = useMemo(()=>serviceCombinationSummary(snapshot?.rows ?? []),[snapshot])
  const {counts,matches:filtered} = useMemo(()=>serviceList(snapshot?.rows ?? [],query,filter),[snapshot,query,filter])
  const matches = useMemo(()=>sortServices(filterServiceCombination(filtered,selection),sort,serviceState),[filtered,selection,sort])
  const summary = serviceSummary(counts)
  const {issues} = statusSummary
  function clearFilters() {
    search('')
    select('all')
    setSelection('all')
    input.current?.focus()
  }
  function download() {
    if (!matches.length) return
    try {
      downloadFile(serviceFileName(new Date()),serviceCsv(matches))
      setDownloadFailed(false)
    } catch { setDownloadFailed(true) }
  }
  // Keep the selected unit mounted across hidden views, just like the list.
  // Going back unmounts it, so late replies cannot populate a different unit.
  if (selected) return <Journal key={selected} {...props} unit={selected} back={()=>showJournal('')}/>
  if (!props.visible) return null
  return <section className="services" aria-label="systemd 服务状态" aria-busy={busy} style={{lineHeight:1.2}}>
    <div className="metric-heading" style={{paddingInline:6,gap:4,flexWrap:'wrap',height:'auto',minHeight:30}}>
      <Icon name="server" size={17}/><h2>systemd</h2><small>只读</small>
      <span className="grow"/>
      <Button label="导出当前筛选结果为 CSV" icon="download" disabled={!matches.length} onClick={download}/>
      <Button label="刷新服务状态" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert" style={{padding:'2px 4px',flexShrink:1,overflow:'auto'}}>
      {error}{snapshot && '。仍显示上次结果。'}
    </div>}
    {!snapshot && busy && <div className="hint">正在读取服务列表…</div>}
    {snapshot && <>
      <div role="group" aria-label="全部服务状态汇总">
        <div className="service-counts" style={{padding:'2px',fontSize:11,whiteSpace:'nowrap'}}>
          <div><b style={{lineHeight:1.1}}>{summary.all}</b>服务总数</div>
          <div className="running" title="运行中占比按完整快照计算">
            <b style={{lineHeight:1.1}}>{summary.running}</b>运行中 {runningPercent(counts)}%
          </div>
          <div className="failed" title="失败占比按完整快照计算">
            <b style={{lineHeight:1.1}}>{summary.failed}</b>失败 {summary.failedPercent}%
          </div>
        </div>
        <div className="container-summary" style={{margin:'0 6px 3px'}}>
          <span>已停止 {summary.stopped}</span>
          <span>其他 {summary.other}</span>
          <span style={{color:issues.abnormal?'var(--amber)':undefined}}
            title={issueKeys.map(key=>serviceIssues[key]+' '+issues[key]).join('，')}>异常 {issues.abnormal}</span>
        </div>
      </div>
      <div className="service-filter snapshot-tools" style={{margin:'0 6px',gap:4}}>
        <label className="search" style={{height:26,paddingInline:4,gap:4}}>
          <Icon name="search" size={14}/>
          <input ref={input} type="search" aria-label="搜索服务名称或描述" placeholder="名称或描述" style={{height:'100%'}}
            maxLength={256} value={query} onChange={e=>search(e.target.value)}/>
        </label>
        <select aria-label="筛选服务状态" value={filter} style={{padding:'0 2px',alignSelf:'stretch'}}
          onChange={e=>select(e.target.value as ServiceFilter)}>
          {Object.entries(serviceFilters).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      <CombinationFilter summary={statusSummary} value={selection} onChange={setSelection}/>
      <div className="container-summary container-order" style={{margin:'2px 6px',fontSize:11}}>
        <div>
          <span role="status">显示 {matches.length} 项</span>
          {downloadFailed && <div role="alert" style={{color:'var(--error)'}}
            title="无法发起 CSV 下载，请检查浏览器下载设置。">CSV 下载失败</div>}
        </div>
        <div className="range" role="group" aria-label="服务排序" style={{padding:1,lineHeight:1.35}}>
          <button type="button" aria-pressed={sort===null} disabled={!matches.length} style={{flex:'1 0 auto'}}
            title="恢复服务快照原序" onClick={()=>order(null)}>默认</button>
          {columns.map(column=>{
            const active = sort?.column===column
            const label = serviceColumns[column]
            const next = nextServiceSort(sort,column)
            return <button type="button" key={column} data-sort={column} aria-pressed={active}
              disabled={!matches.length} style={{flex:'1 0 auto'}}
              aria-label={label+(active ? (sort.descending?'降序':'升序') : '')}
              title={'按'+label+(next.descending?'降序':'升序')+'排列'+(column==='state'?'，升序为失败、已停止、运行中、其他，未知状态始终在最后':'')}
              onClick={()=>order(next)}>{label}{active && (sort.descending?' ↓':' ↑')}</button>
          })}
        </div>
      </div>
      <ul className="service-list" aria-label="服务列表" ref={list} style={{lineHeight:1.55}}>
        {!matches.length && <li className="hint">
          {summary.all?'没有匹配的服务':'暂无服务'}，无法导出 CSV。
          {(query || filter!=='all' || selection!=='all') && <button type="button" className="reset-filters"
            title="清除关键词、服务状态和组合筛选" onClick={clearFilters}>清除筛选</button>}
        </li>}
        {matches.map(unit=>{
          const state = serviceState(unit)
          return <li key={unit.name} className="service-row">
            <div><strong>{unit.name}</strong><span className={state}>{serviceFilters[state]}</span></div>
            <code title="加载状态 / 活动状态 / 子状态">{unit.load} / {unit.active} / {unit.sub}</code>
            {unit.description && <p dir="auto">{unit.description}</p>}
            {supportsJournal(unit.name)
              ? <button className="read-only" aria-label={'查看 '+unit.name+' 的日志'} disabled={busy}
                  onClick={()=>showJournal(unit.name)}><Icon name="file" size={14}/>查看日志</button>
              : <small>此名称不支持日志查询</small>}
          </li>
        })}
      </ul>
      <SnapshotTime time={snapshot.time} busy={busy}/>
    </>}
  </section>
}

type JournalProps = SnapshotProps & {unit:string; back:()=>void}
type JournalSnapshot = {entries:JournalEntry[]; time:Date}

function Journal({api,sessionId,visible,unit,back}:JournalProps) {
  const [snapshot,update] = useState<JournalSnapshot>()
  const [limit,select] = useState<JournalLimit>(200)
  const [query,search] = useState('')
  const [busy,wait] = useState(false)
  const [error,warn] = useState('')
  const [copying,setCopying] = useState(false)
  const [notice,report] = useState('')
  const warningId = useId()
  const pending = useRef(false)
  const list = useRef<HTMLOListElement>(null)
  const summary = useMemo(()=>journalSummary(snapshot?.entries ?? []),[snapshot])
  const allLines = useMemo(()=>journalLines(snapshot?.entries ?? [],''),[snapshot])
  const levelCounts = useMemo(()=>journalLevelCounts(allLines),[allLines])
  const [selectedLevels,setSelectedLevels] = useState<JournalLevel[]>(()=>[...journalLevels])
  const lines = useMemo(()=>filterJournalLines(allLines,query,selectedLevels),[allLines,query,selectedLevels])

  const refresh = useCallback(async (count:JournalLimit)=>{
    if (pending.current) return
    pending.current = true
    select(count)
    wait(true)
    warn('')
    report('')
    try {
      const entries = api.preview
        ? ['演示服务启动','演示任务已完成'].map((message,i)=>({timestamp:Date.now()-(1-i)*60000,message:unit+' · '+message}))
        : await api.invoke('read_journal',{sessionId,unit,lines:count})
      update({entries,time:new Date()})
    } catch (e) {
      warn(journalError(e))
    } finally {
      pending.current = false
      wait(false)
    }
  },[api,sessionId,unit])
  useEffect(()=>{ void refresh(200) },[refresh])
  useEffect(()=>{
    const node = list.current
    if (node) node.scrollTop = node.scrollHeight
  },[visible,lines])

  async function copy() {
    if (!lines.length || pending.current) return
    pending.current = true
    setCopying(true)
    let success = false
    try {
      if (!api.preview) await navigator.clipboard.writeText(lines.join('\n'))
      success = true
      report(api.preview?'已模拟复制，未写入剪贴板':'已复制 '+lines.length+' 行日志')
    } catch {
      report('复制失败，请检查剪贴板权限')
    } finally {
      pending.current = false
      setCopying(false)
    }
    if (!api.preview) void api.invoke('audit_journal_copy',{sessionId,success}).catch(()=>{})
  }

  function download(format:JournalFormat) {
    if (!lines.length || pending.current) return
    try {
      downloadFile(journalFileName(unit,format,new Date()),format==='csv'?journalCsv(lines):journalText(lines))
      report('')
    } catch {
      report('无法发起下载，请检查下载设置')
    }
  }

  function toggleLevel(level:JournalLevel) {
    setSelectedLevels(current => current.includes(level)
      ? current.filter(value=>value!==level)
      : [...current,level])
    report('')
  }

  if (!visible) return null
  return <section className="services" aria-label="systemd 服务日志" aria-busy={busy}>
    <div className="metric-heading" style={{paddingInline:8,gap:4,flexWrap:'wrap',height:'auto',minHeight:32}}>
      <h2>服务日志</h2><small>只读</small>
      <span className="grow"/>
      <Button label="刷新服务日志" icon="refresh" disabled={busy || copying} onClick={()=>void refresh(limit)}/>
      <Button label="复制可见日志" icon="copy" disabled={busy || copying || !lines.length} onClick={()=>void copy()}/>
      <Button label="返回服务列表" icon="close" onClick={back}/>
    </div>
    <div className="process-note" style={{marginBlock:'0 4px'}}>
      <strong className="server-tags" title={unit}>{unit}</strong>
      <p id={warningId} style={{color:'var(--amber)'}}>日志可能含敏感信息，请勿外发。</p>
      {snapshot && <div className="container-summary" style={{margin:0,fontSize:11}}
        role="group" aria-label="完整日志快照统计" title="按完整快照的消息正文统计，同一消息从第二次出现起计为重复行">
        <span>未提供级别</span>
        <span>共 {summary.distinct} 种消息</span>
        <span>重复 {summary.repeated} 行</span>
      </div>}
    </div>
    <div className="service-filter" style={{gap:4,margin:'0 8px 4px'}}>
      <label className="search" style={{height:28,flex:1,minWidth:0,margin:0,paddingInline:6}}>
        <Icon name="search"/>
        <input type="search" aria-label="过滤服务日志" placeholder="本地过滤日志" maxLength={256} style={{height:'100%'}}
          spellCheck={false} autoComplete="off" disabled={copying} value={query}
          onChange={e=>{search(e.target.value);report('')}}/>
      </label>
      <span role="status">{snapshot && lines.length+' / '+snapshot.entries.length+' 行'}</span>
    </div>
    <div className="range" role="group" aria-label="日志级别筛选" style={{margin:'0 8px',padding:1}}>
      {journalLevels.map(level=>
        <button type="button" key={level} aria-pressed={selectedLevels.includes(level)}
          aria-label={journalLevelLabels[level]+'，'+levelCounts[level]+' 行'}
          disabled={!snapshot || busy || copying} style={{flexDirection:'column',gap:0,padding:'1px 0',lineHeight:1.15}}
          onClick={()=>toggleLevel(level)}>
          {journalLevelLabels[level]}<span>{levelCounts[level]}</span>
        </button>)}
    </div>
    <div className="service-filter process-tools" style={{margin:'4px 8px',gap:4,lineHeight:1.35}}>
      <select aria-label="日志行数" value={limit} disabled={busy || copying} style={{padding:2}}
        onChange={e=>void refresh(Number(e.target.value) as JournalLimit)}>
        {journalLimits.map(n=><option key={n} value={n}>最近 {n} 行</option>)}
      </select>
      {(['txt','csv'] as const).map(format=>
        <button type="button" key={format} aria-label={'导出匹配日志为 '+format.toUpperCase()}
          title="导出匹配行" style={{paddingInline:4,gap:4}}
          aria-describedby={warningId} disabled={busy || copying || !lines.length} onClick={()=>download(format)}>
          <Icon name="download" size={14}/>{format.toUpperCase()}
        </button>)}
    </div>
    {error && <div className="warning" role="alert" style={{padding:2,lineHeight:1.3}}>
      {error}{snapshot && '，仍显示上次结果'}
    </div>}
    <ol className="service-list" aria-label="日志内容" ref={list}>
      {!snapshot && <li className="hint">{busy?'正在读取日志…':'请手动刷新日志'}</li>}
      {snapshot && !lines.length && <li className="hint">{snapshot.entries.length?'没有匹配的日志':'暂无日志'}，无法导出。</li>}
      {lines.map((line,i)=><li className="service-row" key={i}><p style={{fontFamily:'var(--mono)'}}>{line}</p></li>)}
    </ol>
    {notice ? <div className="snapshot-time" role="status">{notice}</div> :
      snapshot && <SnapshotTime time={snapshot.time} busy={busy}/>}
  </section>
}
