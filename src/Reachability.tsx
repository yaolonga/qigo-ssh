import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { routeFor, type Backend, type Profile } from './api'
import { Button, Icon } from './Icon'
import { reachabilityAddress, reachabilityFileName, type Check } from './reachabilityExport'
import {
  filterReachabilityRows, reachabilityView, reachabilityViewCsv, statusFilters, statusLabels, type StatusFilter,
} from './reachabilityFilter'
import {
  bandFilters, filterReachabilityBands, reachabilityBand, reachabilityBandSummary, type BandFilter, type LatencyResult,
} from './reachabilityBands'
import { nextSort, reachabilityColumns, type ReachabilityColumn, type ReachabilitySort } from './reachabilitySort'
import { expiredReachabilityCount, expiryMinutes, reachabilitySummary } from './reachabilitySummary'

export function useReachability(api:Backend, index:Map<string,Profile>) {
  const [checks,setChecks] = useState(new Map<string,Check>())
  const [busy,setBusy] = useState(false)
  const pending = useRef(new Set<string>())
  useSummaryEntry(index,checks)

  // Also discard late replies for a renamed, rerouted or removed entry.
  function invalidate(id:string) {
    const affected = [...index.values()].filter(p=>routeFor(p,index).some(h=>h.id === id))
    for (const p of affected) pending.current.delete(p.id)
    setChecks(previous=>{
      const next = new Map(previous)
      for (const p of affected) next.delete(p.id)
      return next
    })
  }

  // Only explicit button clicks enter this queue. A batch covers the full saved list.
  async function run(rows:Profile[]) {
    if (busy || !rows.length) return
    setBusy(true)
    const jobs = pending.current = new Set(rows.map(p=>p.id))
    setChecks(previous=>{
      const next = new Map(previous)
      for (const {id} of rows) next.set(id,{...previous.get(id),phase:'queued'})
      return next
    })
    let cursor = 0
    async function worker() {
      while (cursor < rows.length) {
        const {id} = rows[cursor++]
        if (!jobs.has(id)) continue
        setChecks(prev=>new Map(prev).set(id,{...prev.get(id),phase:'running'}))
        let outcome:Check
        try {
          const result = await api.invoke('check_reachability',{id})
          outcome = {phase:'done',time:new Date(),result}
        } catch (e) {
          outcome = {phase:'done',time:new Date(),failure:String(e)}
        }
        if (jobs.delete(id)) setChecks(prev=>new Map(prev).set(id,outcome))
      }
    }
    try { await Promise.all(Array.from({length:Math.min(4,rows.length)},worker)) }
    finally { setBusy(false) }
  }

  return {busy,checks,run,invalidate}
}

type Results = {index:ReadonlyMap<string,Profile>; checks:ReadonlyMap<string,Check>}

// App only renders CheckButton for visible rows. The filter bar remains
// available even when every connection is hidden and needs no extra row.
function useSummaryEntry(index:Results['index'],checks:Results['checks']) {
  const mount = useRef<{host:HTMLDivElement;root:Root}>(null)
  useLayoutEffect(()=>{
    const host = document.createElement('div')
    const root = createRoot(host)
    mount.current = {host,root}
    // Keep quick connect and terminal search from handling the modal's keys.
    function guard(e:KeyboardEvent) {
      const shortcut = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && ['k','f'].includes(e.key.toLowerCase())
      if (e.isComposing || (!shortcut && e.key!=='Escape')) return
      if (!(e.target instanceof Element && e.target.closest('dialog[data-reachability]'))) return
      if (shortcut) e.preventDefault()
      else e.stopImmediatePropagation() // Leave native Escape handling to the input/dialog.
    }
    window.addEventListener('keydown',guard,true)
    return ()=>{
      window.removeEventListener('keydown',guard,true)
      host.remove()
      queueMicrotask(()=>root.unmount())
    }
  },[])
  // App can replace the sidebar without changing the profiles or checks.
  useLayoutEffect(()=>{
    const {host} = mount.current!
    if (host.isConnected) return
    const bar = document.querySelector('.sidebar > .server-filters')
    if (bar) bar.append(host)
    else host.remove()
  })
  useLayoutEffect(()=>{
    mount.current!.root.render(<SummaryEntry index={index} checks={checks}/>)
  },[index,checks])
}

function SummaryEntry(props:Results) {
  const [open,setOpen] = useState(false)
  return <>
    <button className="square" aria-haspopup="dialog" aria-label="连通性汇总" title="连通性汇总 · 查看检测结果并导出 CSV"
      style={{height:30,color:'var(--teal)',background:'var(--selected)'}} onClick={()=>setOpen(true)}>
      <Icon name="pulse" size={17}/>
    </button>
    {open && createPortal(<SummaryDialog {...props} close={()=>setOpen(false)}/>,document.body)}
  </>
}

const filters = Object.keys(statusFilters) as StatusFilter[]
const columns = Object.keys(reachabilityColumns) as ReachabilityColumn[]
const colors = {
  all:'var(--bright)',reachable:'var(--teal)',unreachable:'var(--error)',unknown:'var(--amber)',
  unchecked:'var(--sub)',queued:'var(--sub)',running:'var(--blue)',
}

function resultLabel(row:LatencyResult) {
  const label = statusLabels[row.status]
  const band = reachabilityBand(row)
  if (band==='unchecked' || row.status==='unknown') return label
  if (band==='unknown') return label+' · 延迟未知'
  return label+' · '+row.latencyMs+' ms'+(band==='unreachable' ? '' : ' · '+bandFilters[band].label)
}

function ExpiredChecks({rows}:Pick<ReturnType<typeof reachabilityView>,'rows'>) {
  const [,tick] = useState(0)
  useEffect(()=>{
    const refresh = ()=>tick(n=>n+1)
    const timer = window.setInterval(refresh,30_000)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange',refresh)
    }
  },[])
  const expired = expiredReachabilityCount(rows,Date.now())
  return <span style={{color:expired ? 'var(--amber)' : undefined}} title="仅统计已完成的检测。过期结果仍参与汇总，可在侧栏手动复测。">
    过期 {expired}（超过 {expiryMinutes} 分钟）
  </span>
}

function latency(ms:number|null) {
  return ms===null ? '未知' : ms+' ms'
}

function LatencySummary({sampleCount,medianMs,p95Ms,slowest}:ReturnType<typeof reachabilitySummary>) {
  const target = slowest && reachabilityAddress(slowest)
  const scope = slowest?.isJump ? ' · 仅测跳板机 '+slowest.checkedName : ''
  return <div className="container-summary" style={{margin:'0 0 5px',gap:8,fontVariantNumeric:'tabular-nums'}}>
    <span title="统计全部有效耗时，含不可达。偶数条取中间两项的平均值为中位数。P95 按升序取第 ⌈样本数 × 0.95⌉ 项。">
      延迟 {sampleCount} 条 · 中位数 <strong>{latency(medianMs)}</strong> · P95 <strong>{latency(p95Ms)}</strong>
    </span>
    {slowest ? <span style={{display:'flex',gap:4,flex:'1 1 auto',minWidth:0,justifyContent:'flex-end'}}
      title={slowest.name+' · '+target+scope}>
      <span style={{whiteSpace:'nowrap'}}>最慢目标{slowest.isJump && '（仅测跳板机）'}</span>
      <bdi style={{minWidth:0,overflow:'hidden',whiteSpace:'nowrap',textOverflow:'ellipsis',color:'var(--bright)'}}>{slowest.name?.trim() || target}</bdi>
      <span style={{color:colors[slowest.status],flexShrink:0}}>{statusLabels[slowest.status]} · {latency(slowest.latencyMs)}</span>
    </span> : <span>最慢目标 未知</span>}
  </div>
}

function SummaryDialog({index,checks,close}:Results & {close:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [query,search] = useState('')
  const [filter,select] = useState<StatusFilter>('all')
  const [band,setBand] = useState<BandFilter>('all')
  const [sort,setSort] = useState<ReachabilitySort>(null)
  const [downloadFailed,failDownload] = useState(false)
  const view = useMemo(()=>reachabilityView(index,checks),[index,checks])
  const {rows,progress} = view
  const summary = useMemo(()=>reachabilitySummary(view),[view])
  const {statuses,completed} = summary
  const bands = useMemo(()=>reachabilityBandSummary(rows),[rows])
  const {matches:filtered} = useMemo(()=>filterReachabilityRows(rows,filter,query,sort),[rows,filter,query,sort])
  const matches = useMemo(()=>filterReachabilityBands(filtered,band),[filtered,band])
  useLayoutEffect(()=>{
    const panel = dialog.current!
    panel.showModal()
    input.current?.focus()
    return ()=>panel.close()
  },[])
  useLayoutEffect(()=>{
    list.current?.scrollTo(0,0)
    failDownload(false)
  },[filter,band,query,sort])

  function download() {
    if (!matches.length) return
    failDownload(false)
    try {
      const blob = new Blob(['\uFEFF',reachabilityViewCsv(matches)],{type:'text/csv;charset=utf-8'})
      const link = document.createElement('a')
      const url = URL.createObjectURL(blob)
      try {
        link.download = reachabilityFileName(new Date())
        link.href = url
        document.body.append(link)
        link.click()
      } finally {
        link.remove()
        window.setTimeout(()=>URL.revokeObjectURL(url),1000)
      }
    } catch { failDownload(true) }
  }

  return <dialog ref={dialog} data-reachability className="transfer-panel" aria-label="TCP 连通性汇总"
    onCancel={e=>{e.preventDefault();close()}}>
    <header><h2>TCP 连通性汇总</h2><Button label="关闭连通性汇总" icon="close" onClick={close}/></header>
    <div className="container-summary" style={{marginInline:0}}>
      <span>共 {statuses.all.count} 个连接 · 已完成 {completed} · 可达率 {statuses.reachable.percent}%</span>
      <span>未发起 {progress.unchecked} · 等待检测 {progress.queued} · 检测中 {progress.running}</span>
      <ExpiredChecks rows={rows}/>
    </div>
    <LatencySummary {...summary}/>
    <div className="snippet-tools">
      <div className="container-counts" role="group" aria-label="按检测状态筛选"
        style={{display:'flex',flex:'1 1 100%',flexWrap:'wrap',padding:0,gap:6}}>
        {filters.map(key=><button type="button" key={key} aria-pressed={filter===key} onClick={()=>select(key)}
          style={{flex:'1 1 100px',fontSize:12}}>
          <b style={{color:colors[key]}}>{statuses[key].count}</b>
          {statusFilters[key]}
          {key!=='all' && key!=='unchecked' && ' · '+statuses[key].percent+'%'}
        </button>)}
      </div>
      <div className="container-counts" role="group" aria-label="按延迟分档筛选"
        style={{display:'flex',flex:'1 1 100%',flexWrap:'wrap',padding:0,gap:4}}>
        {bands.map(({key,label,hint,count,percent})=><button type="button" key={key} title={hint}
          aria-pressed={band===key} aria-label={`${label}，${count} 个连接，占 ${percent}%。${hint}`}
          onClick={()=>setBand(key)}
          style={{flex:'1 1 76px',fontSize:12,lineHeight:1.4,whiteSpace:'normal',overflowWrap:'anywhere'}}>
          {label}
          <span style={{display:'block',font:'12px/1.4 var(--mono)'}}><strong>{count}</strong> {percent}%</span>
        </button>)}
      </div>
      <label className="search"><Icon name="search" size={15}/>
        <input ref={input} type="search" aria-label="搜索连通性结果" placeholder="搜索连接名、地址、端口、入口或错误"
          autoComplete="off" spellCheck={false} value={query} onChange={e=>search(e.target.value)}/>
      </label>
      {(query || filter!=='all' || band!=='all') && <button type="button" className="reset-filters"
        onClick={()=>{search('');select('all');setBand('all');input.current?.focus()}}>
        清除筛选
      </button>}
      <div className="process-tools" role="group" aria-label="连通性排序" style={{fontSize:12,lineHeight:1.5,flexWrap:'nowrap'}}>
        <button type="button" aria-pressed={!sort} disabled={!matches.length} title="恢复已保存连接的原顺序"
          onClick={()=>setSort(null)}>原序</button>
        {columns.map(column=>{
          const {label} = reachabilityColumns[column]
          const hint = column==='status' ? '升序为可达、不可达，未知与未检测始终排在最后' : reachabilityColumns[column].hint
          const active = sort?.column===column
          const next = nextSort(sort,column)
          return <button type="button" key={column} data-sort={column} aria-pressed={active} disabled={!matches.length}
            aria-label={label+(active ? (sort.descending?'，当前降序':'，当前升序') : '')}
            title={'按'+label+(next.descending?'降序':'升序')+'排列。'+hint}
            onClick={()=>setSort(next)}>{label}{active && (sort.descending?' ↓':' ↑')}</button>
        })}
      </div>
      <button className="primary" disabled={!matches.length} onClick={download}
        title="按列表顺序导出当前筛选结果为 CSV"><Icon name="download" size={15}/>导出 CSV</button>
    </div>
    <div className="container-summary" style={{marginInline:0}}>
      <span role="status">显示 {matches.length} / {statuses.all.count} 个连接</span>
      <span>未检测含等待和检测中。状态占比按已完成数，延迟分档占比按全部连接。</span>
    </div>
    {downloadFailed && <div className="warning" role="alert">无法发起 CSV 下载，请检查浏览器下载设置。</div>}
    <ul className="container-list" aria-label="连通性结果" tabIndex={0} ref={list}>
      {!matches.length && <li className="hint">
        {index.size ? '没有匹配的连接' : '尚未添加连接'}，无法导出 CSV。
      </li>}
      {matches.map(row=><li className="container-row" key={row.id}>
        <div style={{flexWrap:'wrap'}}>
          <strong><bdi>{row.name}</bdi></strong>
          <span style={{color:colors[row.status]}}>{resultLabel(row)}</span>
        </div>
        <div style={{flexWrap:'wrap',color:'var(--detail)',fontSize:12}}>
          <bdi>{reachabilityAddress(row)}</bdi>
          {row.time && <time dateTime={row.time.toISOString()}>{row.time.toLocaleString('zh-CN')}</time>}
        </div>
        {row.isJump && <small>仅测跳板机 <bdi>{row.checkedName}</bdi></small>}
        {row.errorSummary && <small><bdi>{row.errorSummary}</bdi></small>}
      </li>)}
    </ul>
    <small style={{marginTop:8}}>经跳板时仅检测最外层入口。CSV 含连接名和地址，请妥善保管。</small>
  </dialog>
}

export function CheckButton({profile, entry, check, disabled, onClick}:{
  profile:Profile; entry:Profile; check?:Check; disabled:boolean; onClick:()=>void
}) {
  const result = check?.result
  const pending = check && check.phase !== 'done'
  const state = pending ? 'pending' : result?.reachable ? 'ok' : check ? 'bad' : ''
  const text = !check ? '未检测' : check.phase === 'queued' ? '等待检测' :
    pending ? '检测中…' : !result ? '检测失败' : result.reachable ?
    `可达 · ${result.latencyMs} ms` : '不可达 · ' + result.message
  const jump = result?.isJump ?? (entry.id !== profile.id)
  const scope = jump ? '仅测跳板机 ' + (result?.checkedName ?? entry.name) : ''
  const title = ['检测 TCP 可达性',scope || entry.name,text,check?.failure,
    check?.time && '上次检测 ' + check.time.toLocaleString('zh-CN')].filter(Boolean).join(' · ')
  return <button className={'health '+state} aria-label={'检测 '+profile.name+' · '+title}
    title={title} disabled={disabled} onClick={onClick}>
    {scope && <span className="health-scope">{scope}</span>}
    <span className="health-status"><Icon name="pulse" size={13}/>{check ? text : '检测'}</span>
    {check?.time ? <time dateTime={check.time.toISOString()}>
      {check.time.toLocaleTimeString('zh-CN',{hour12:false})}
    </time> : null}
    {check?.failure && !pending && <span className="health-scope">{check.failure}</span>}
  </button>
}
