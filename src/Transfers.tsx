import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { bytes, type Backend, type Progress, type Transfer, type TransferPolicy, type TransferSnapshot } from './api'
import { Modal } from './Dialogs'
import { Icon } from './Icon'
import { formatEta, queueEta, smoothTransferSpeeds, transferEta, type TransferSpeeds } from './transferEta'
import { directions, phases, transferCsv, transferFileName, transferStatus, transferSummary, transferTotals } from './transferExport'
import { transferList, type DirectionFilter, type TransferFilter } from './transferList'
import { nextSort, sortTransfers, transferColumns, type TransferColumn, type TransferSort } from './transferSort'
import { summarizeTransfers } from './transferSummary'

const phaseFilters = Object.keys(phases) as TransferFilter[]
const directionFilters = Object.keys(directions) as DirectionFilter[]
const summaryDirections = directionFilters.filter(key=>key!=='all')
const sortColumns = Object.keys(transferColumns) as TransferColumn[]
const policies = { skip:'跳过', overwrite:'覆盖', rename:'自动重命名' }
const pending = (r:Transfer) => r.phase === 'waiting' || r.phase === 'running'

export function useTransfers(api:Backend) {
  const [snapshot,set] = useState<TransferSnapshot & {speeds:TransferSpeeds}>()
  const [error,warn] = useState<Error>()
  const request = useRef(0)
  const refresh = useCallback(async()=>{
    const token = ++request.current
    try {
      const next = await api.invoke('transfer_status',undefined)
      if (request.current===token) {
        set(previous=>({...next,speeds:smoothTransferSpeeds(next,previous?.speeds)}))
        warn(undefined)
      }
    } catch (e) {
      if (request.current===token) warn(new Error(String(e)))
    }
  },[api])
  const rows = snapshot?.rows ?? []
  const active = rows.filter(pending).length
  const conflict = rows.find(r=>r.conflict)
  // The dialog can be closed while work continues or a session disconnects.
  useEffect(()=>{
    if (!active && !error) return
    const timer = window.setTimeout(()=>void refresh(),error?2000:conflict?480:250)
    return ()=>window.clearTimeout(timer)
  },[snapshot,active,conflict,error,refresh])

  const uploaded = new Map<string,string>()
  for (const r of rows) if (r.direction==='upload' && r.phase==='completed') uploaded.set(r.sessionId,r.id)
  return {rows, progress:snapshot?.progress, speeds:snapshot?.speeds, active, conflict, uploaded, refresh, error:error?.message}
}
type State = ReturnType<typeof useTransfers>

export function TransferButton({state,open}:{state:State; open:()=>void}) {
  const {active,rows,conflict,progress,error} = state
  const note = error ? '读取失败' : conflict ? '同名待处理'
    : active ? active+' 项'+(progress?.percent==null ? '' : ' · '+progress.percent+'%')
    : rows.some(r=>r.phase==='failed') ? '有失败' : rows.length || ''
  return <button className={'queue-button'+(error||conflict?' attention':active?' success':'')}
    aria-label="传输队列" onClick={open}><Icon name="forward" size={14}/>传输队列 {note}</button>
}

function Meter({value:p,title,note,speed=p.speed,eta}:{
  value:Progress; title:string; note?:string; speed?:number; eta?:number | null
}) {
  const amount = p.bytes.toLocaleString('zh-CN')+' 字节'+(p.total==null?'':' / '+p.total.toLocaleString('zh-CN')+' 字节')
  const rate = !Number.isFinite(speed) || speed<0 ? '—' : speed>0 && speed<1 ? '<1 B/s' : bytes(speed)+'/s'
  return <div className="transfer-meter" title={amount}>
    <div><span>{bytes(p.bytes)} / {p.total==null?'大小未知':bytes(p.total)}</span>
      <span title={eta===undefined?undefined:'平滑速度，CSV 保留原始速度'}>{rate}</span>
      <b>{p.percent==null?'—':p.percent+'%'}</b></div>
    <progress aria-label={title} max={100} value={p.percent ?? undefined}/>
    {(note || eta!==undefined) && <div>
      {eta!==undefined && <small title={eta===null?'暂时无法估算剩余时间':'按平滑速度估算，仅计算剩余字节'}>
        预计剩余 {formatEta(eta)}
      </small>}
      {note && <small>{note}</small>}
    </div>}
  </div>
}

function ByteCount({value}:{value:bigint}) {
  return <span title={value.toLocaleString('zh-CN')+' 字节'}>{bytes(Number(value))}</span>
}

function Volume({totals,count}:{totals:ReturnType<typeof transferTotals>; count:number}) {
  return <>已传 <ByteCount value={totals.bytes}/>
    {(!totals.unknown || totals.unknown<count) &&
      <> · {totals.unknown?'已知大小':'总大小'} <ByteCount value={totals.knownTotal}/></>}
    {totals.unknown>0 && <> · {totals.unknown} 项大小未知</>}
  </>
}

function MatchSummary({rows}:{rows:readonly Transfer[]}) {
  const summary = useMemo(()=>summarizeTransfers(rows),[rows])
  const {all} = summary
  const byteRate = (percent:number | null) => percent===null ? '—' : percent+'%'
  return <details className="inventory-summary" style={{overflowWrap:'anywhere',fontVariantNumeric:'tabular-nums'}}>
    <summary style={{padding:'4px 5px',gap:'2px 6px',flexWrap:'wrap'}}>
      <Icon name="down" size={14}/>当前结果汇总
      <span style={{marginLeft:'auto'}}>任务完成率 {all.taskPercent}%</span>
      <span>字节完成率 {byteRate(all.bytePercent)}</span>
      <span>失败 {all.failedPercent}%</span>
      <span>已取消 {all.cancelledPercent}%</span>
      <span>大小未知 {all.unknown} 项</span>
    </summary>
    <div style={{padding:'0 5px 5px'}}>
      <small>共 {all.count} 项 · <Volume totals={all} count={all.count}/></small>
      <div>已完成 {all.phases.completed.count} 项，失败 {all.phases.failed.count} 项，已取消 {all.phases.cancelled.count} 项。三项占比均按当前结果的任务数计算。</div>
      <div>{all.bytePercent===null
        ? (all.unknown===all.count?'所有任务大小未知':'已知总大小为 0 B')+'，无法计算字节完成率。'
        : <>字节完成率按大小已知的任务计算，含失败和已取消项。已传 <ByteCount value={all.creditedBytes}/> / 总大小 <ByteCount value={all.knownTotal}/>，每项最多计入其总大小。</>}</div>
    </div>
    <table aria-label="当前结果按方向和状态汇总">
      <thead><tr>
        <th scope="col" style={{width:'16%'}}>状态</th>
        {summaryDirections.map(key=><th key={key} scope="col" style={{width:'42%',minWidth:0}}>{directions[key]}</th>)}
      </tr></thead>
      <tbody>{phaseFilters.map(phase=><tr key={phase}>
        <th scope="row" style={{position:'static'}}>{phase==='all'?'合计':phases[phase]}</th>
        {summaryDirections.map(key=>{
          const group = summary[key]
          const part = phase==='all' ? group : group.phases[phase]
          return <td key={key}>{part.count} 项
            {part.count>0 && <> · <Volume totals={part} count={part.count}/></>}
            {phase==='all' && part.count>0 && <small>任务完成率 {group.taskPercent}% · 字节完成率 {byteRate(group.bytePercent)}</small>}
          </td>
        })}
      </tr>)}</tbody>
    </table>
  </details>
}

function Conflict({row,busy,resolve}:{row:Transfer; busy:boolean; resolve:(policy:TransferPolicy,all:boolean)=>void}) {
  const [policy,choose] = useState<TransferPolicy>('skip')
  const [all,apply] = useState(false)
  return <div className="transfer-conflict">
    <strong><bdi>{row.serverName}</bdi> · {directions[row.direction]}目标已存在同名文件「<bdi title={row.destination}>{row.destination}</bdi>」</strong>
    <div>
      <select aria-label="冲突处理" value={policy} onChange={e=>choose(e.target.value as TransferPolicy)}>
        {Object.entries(policies).map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select>
      <label className="check"><input type="checkbox" checked={all} onChange={e=>apply(e.target.checked)}/>本批冲突全部应用</label>
      <button className={policy==='overwrite'?'remove':'primary'} disabled={busy}
        onClick={()=>resolve(policy,all)}>确认{policies[policy]}</button>
    </div>
  </div>
}

export function Transfers({api,state,close}:{api:Backend; state:State; close:()=>void}) {
  const [busy,wait] = useState(false)
  const [error,warn] = useState('')
  const [downloadFailed,failDownload] = useState(false)
  const [query,search] = useState('')
  const [filter,select] = useState<TransferFilter>('all')
  const [direction,setDirection] = useState<DirectionFilter>('all')
  const [sort,setSort] = useState<TransferSort>(null)
  const list = useRef<HTMLDivElement>(null)
  const {rows,progress,speeds,active,conflict,refresh} = state
  const {counts,matches:filtered,hiddenConflicts} = useMemo(()=>transferList(rows,query,filter,direction),
    [rows,query,filter,direction])
  const matches = useMemo(()=>sortTransfers(filtered,sort),[filtered,sort])
  const summary = transferSummary(counts)
  const totals = useMemo(()=>transferTotals(rows),[rows])
  const totalEta = useMemo(()=>{
    if (!active) return undefined
    return state.error ? null : queueEta(rows,speeds?.queue ?? 0)
  },[rows,speeds,active,state.error])
  useEffect(()=>{
    list.current?.scrollTo(0,0)
    failDownload(false)
  },[query,filter,direction,sort])
  function resetFilters() {
    search(''); select('all'); setDirection('all')
  }
  function rowMeter(row:Transfer) {
    const speed = speeds?.running.get(row.id)
    let eta
    if (row.phase==='running') eta = state.error ? null : transferEta(row.progress,speed)
    return <Meter value={row.progress} title={row.name+' 进度'} speed={speed} eta={eta}/>
  }
  function download() {
    if (!matches.length) return
    failDownload(false)
    try {
      const blob = new Blob(['\uFEFF',transferCsv(matches)],{type:'text/csv;charset=utf-8'})
      const link = document.createElement('a')
      const url = URL.createObjectURL(blob)
      try {
        link.href = url
        link.download = transferFileName(new Date())
        document.body.append(link)
        link.click()
      } finally {
        link.remove()
        window.setTimeout(()=>URL.revokeObjectURL(url),1000)
      }
    } catch { failDownload(true) }
  }
  async function act(fn:()=>Promise<void>) {
    if (busy) return
    wait(true); warn('')
    try { await fn() } catch (e) { warn(String(e)) }
    finally { await refresh(); wait(false) }
  }
  // Keep the header and actions reachable when warnings and conflicts stack.
  const body = <div style={{display:'flex',flexDirection:'column',minHeight:0,overflow:'auto'}}>
    <div className="transfer-total" style={{flexWrap:'wrap'}}>
      <div className="grow" style={{overflowWrap:'anywhere'}}>
        <strong>全队列 · 已完成 {counts.completed} / {rows.length}</strong>
        {progress && <small><Volume totals={totals} count={rows.length}/></small>}
      </div>
      {progress && <Meter value={progress} title="总进度" note="进度不含失败和已取消项"
        speed={speeds?.queue} eta={totalEta}/>}
    </div>
    {(error || state.error) && <div role="alert" className="warning">{error || state.error}</div>}
    {downloadFailed && <div role="alert" className="warning">无法发起 CSV 下载，请检查浏览器下载设置。</div>}
    {conflict && <Conflict key={conflict.id} row={conflict} busy={busy} resolve={(policy,all)=>
      void act(()=>api.invoke('resolve_transfer',{id:conflict.id,policy,all}))}/>}
    <div className="snippet-tools">
      <label className="search">
        <Icon name="search"/>
        <input type="search" aria-label="搜索文件名、目标名或连接名" placeholder="搜索文件名、目标名或连接名"
          autoComplete="off" spellCheck={false} value={query} onChange={e=>search(e.target.value)}/>
      </label>
      <div className="process-tools" role="group" aria-label="筛选传输方向">
        {directionFilters.map(key=><button key={key} aria-pressed={direction===key}
          onClick={()=>setDirection(key)}>{directions[key]}</button>)}
      </div>
      <button type="button" disabled={!matches.length} onClick={download}
        title={matches.length?'按列表顺序导出当前筛选结果，含连接名和两端文件名':'没有可导出的传输任务'}>
        <Icon name="download" size={14}/>导出 CSV
      </button>
    </div>
    <div className="process-tools" role="group" aria-label="筛选传输状态">
      {phaseFilters.map(key=><button key={key} aria-pressed={filter===key}
        onClick={()=>select(key)}>{phases[key]} {summary[key].count}{key!=='all' && ` (${summary[key].percent}%)`}</button>)}
      <small role="status">显示 {matches.length} / 共 {counts.all} 项</small>
    </div>
    <div className="process-tools" role="group" aria-label="传输队列排序" style={{marginTop:0}}>
      <button type="button" aria-pressed={!sort} disabled={!matches.length} title="恢复队列顺序"
        onClick={()=>setSort(null)}>队列顺序</button>
      {sortColumns.map(column=>{
        const {label,hint} = transferColumns[column]
        const active = sort?.column===column
        const next = nextSort(sort,column)
        return <button type="button" key={column} data-sort={column} aria-pressed={active} disabled={!matches.length}
          aria-label={label+(active ? (sort.descending?'，当前降序':'，当前升序') : '')}
          title={'按'+label+(next.descending?'降序':'升序')+'排列。'+hint}
          onClick={()=>setSort(next)}>{label}{active && (sort.descending?' ↓':' ↑')}</button>
      })}
      <small>排序仅影响列表和 CSV，不改变任务执行顺序。</small>
    </div>
    {(query || filter!=='all' || direction!=='all') && <div className="snippet-tools">
      <small className="grow" role="status">
        {hiddenConflicts>0 && <>有 {hiddenConflicts} 项同名冲突被筛选隐藏，可在上方处理。</>}
        清除操作仍针对完整队列。
      </small>
      <button className="reset-filters" onClick={resetFilters}>清除筛选</button>
    </div>}
    <div className="transfer-list" ref={list}>
      {matches.length>0 && <MatchSummary rows={matches}/>}
      {matches.map(r=><div className={'transfer-row '+r.phase} key={r.id}>
        <Icon name={r.direction} size={17}/>
        <div className="transfer-name">
          <strong title={r.name}><bdi>{r.name}</bdi></strong>
          {r.name!==r.destination && <small title={r.destination}>→ <bdi>{r.destination}</bdi></small>}
          <small title={r.serverName}>{directions[r.direction]} · <bdi>{r.serverName}</bdi></small>
        </div>
        {rowMeter(r)}
        <span className="transfer-phase">{transferStatus(r)}</span>
        {r.cancellable && <button disabled={busy} aria-label={'取消 '+r.name}
          onClick={()=>void act(()=>api.invoke('cancel_transfer',{id:r.id}))}>取消</button>}
        {r.retryable && <button disabled={busy} aria-label={'重试 '+r.name}
          onClick={()=>void act(()=>api.invoke('retry_transfer',{id:r.id}))}>重试</button>}
        {r.reason && <small className="transfer-reason">{r.reason}{r.phase==='failed' && !r.retryable && ' · 原连接已断开，请重新选择文件'}</small>}
      </div>)}
      {!matches.length && <div className="hint" role="status">
        {rows.length?'没有匹配的传输任务，无法导出 CSV。':progress?'暂无传输任务，无法导出 CSV。'
          :state.error?'队列读取失败，无法导出 CSV。':'正在读取队列…'}
      </div>}
    </div>
  </div>
  return <Modal title="SFTP 传输队列" className="transfer-panel" close={close}>
    {body}
    <small>{api.preview ? '演示模式仅模拟文件。上传示例中的 retry.zip 首次传输会失败，可点击重试。'
      : '同一连接按顺序传输。上传中止可能留下 .part 文件，下载中止会清理临时文件。'}</small>
    <footer>
      <button disabled={busy || !counts.completed} onClick={()=>void act(()=>api.invoke('clear_transfers',{finished:false}))}>清除已完成</button>
      <button disabled={busy || !rows.some(r=>!pending(r))}
        onClick={()=>void act(()=>api.invoke('clear_transfers',{finished:true}))}>清除所有已结束</button>
      <span className="grow"/>
      <button onClick={close}>收起队列</button>
    </footer>
  </Modal>
}
