import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { journalLimits, type JournalEntry, type JournalLimit } from './api'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { Button, Icon } from './Icon'
import { journalError, journalLines, serviceFilters, serviceList, serviceState, supportsJournal, type ServiceFilter } from './serviceList'
import { serviceCsv, serviceFileName, serviceSummary } from './serviceExport'
import { journalCsv, journalFileName, journalSummary, journalText, type JournalFormat } from './journalExport'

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
  const [selected,showJournal] = useState('')
  const [downloadFailed,setDownloadFailed] = useState(false)
  const list = useRef<HTMLUListElement>(null)
  useEffect(()=>{
    list.current?.scrollTo(0,0)
    setDownloadFailed(false)
  },[filter,query,snapshot])
  const {counts,matches} = useMemo(()=>serviceList(snapshot?.rows ?? [],query,filter),[snapshot,query,filter])
  const summary = serviceSummary(counts)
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
  return <section className="services" aria-label="systemd 服务状态" aria-busy={busy}>
    <div className="metric-heading" style={{paddingInline:8,gap:4,flexWrap:'wrap',height:'auto',minHeight:45}}>
      <Icon name="server" size={17}/><h2>systemd</h2><small>只读</small>
      <span className="grow"/>
      <Button label="导出当前筛选结果为 CSV" icon="download" disabled={!matches.length} onClick={download}/>
      <Button label="刷新服务状态" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert">{error}{snapshot && '。仍显示上次结果。'}</div>}
    {downloadFailed && <div className="warning" role="alert">无法发起 CSV 下载，请检查浏览器下载设置。</div>}
    {!snapshot && busy && <div className="hint">正在读取服务列表…</div>}
    {snapshot && <>
      <div role="group" aria-label="全部服务状态汇总">
        <div className="service-counts" style={{paddingBlock:8}}>
          <div><b>{summary.all}</b>服务总数</div>
          <div className="running"><b>{summary.running}</b>运行中</div>
          <div className="failed"><b>{summary.failed}</b>失败</div>
        </div>
        <div className="container-summary" style={{marginTop:0}}>
          <span>已停止 {summary.stopped}</span>
          <span>其他 {summary.other}</span>
          <span>失败占比 {summary.failedPercent}%</span>
        </div>
      </div>
      <label className="search">
        <Icon name="search"/>
        <input type="search" aria-label="搜索服务名称或描述" placeholder="搜索服务名称或描述"
          maxLength={256} value={query} onChange={e=>search(e.target.value)}/>
      </label>
      <div className="service-filter" style={{flexWrap:'wrap',gap:4}}>
        <select aria-label="筛选服务状态" value={filter} onChange={e=>select(e.target.value as ServiceFilter)}>
          {Object.entries(serviceFilters).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select>
        <span role="status">显示 {matches.length} 项</span>
      </div>
      <ul className="service-list" aria-label="服务列表" ref={list}>
        {!matches.length && <li className="hint">{summary.all?'没有匹配的服务':'暂无服务'}，无法导出 CSV。</li>}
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
  const lines = useMemo(()=>journalLines(snapshot?.entries ?? [],query),[snapshot,query])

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

  if (!visible) return null
  return <section className="services" aria-label="systemd 服务日志" aria-busy={busy}>
    <div className="metric-heading" style={{paddingInline:8,gap:4,flexWrap:'wrap',height:'auto',minHeight:36}}>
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
    <label className="search" style={{height:30}}>
      <Icon name="search"/>
      <input type="search" aria-label="过滤服务日志" placeholder="本地过滤日志" maxLength={256} style={{height:'100%'}}
        spellCheck={false} autoComplete="off" disabled={copying} value={query}
        onChange={e=>{search(e.target.value);report('')}}/>
    </label>
    <div className="service-filter" style={{flexWrap:'wrap',gap:4,marginBlock:4,lineHeight:1.35}}>
      <select aria-label="日志行数" value={limit} disabled={busy || copying}
        onChange={e=>void refresh(Number(e.target.value) as JournalLimit)}>
        {journalLimits.map(n=><option key={n} value={n}>最近 {n} 行</option>)}
      </select>
      <span role="status">{snapshot && lines.length+' / '+snapshot.entries.length+' 行'}</span>
    </div>
    <div className="process-tools" style={{marginBlock:'0 4px',gap:4,lineHeight:1.35}}>
      <span>导出匹配行</span>
      {(['txt','csv'] as const).map(format=>
        <button type="button" key={format} aria-label={'导出匹配日志为 '+format.toUpperCase()}
          aria-describedby={warningId} disabled={busy || copying || !lines.length} onClick={()=>download(format)}>
          <Icon name="download" size={14}/>{format.toUpperCase()}
        </button>)}
    </div>
    {error && <div className="warning" role="alert" style={{padding:3}}>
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
