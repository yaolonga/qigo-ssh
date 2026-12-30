import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { address, type Backend, type Snippet } from './api'
import type { Controls, Tab } from './Terminal'
import { Button, Icon } from './Icon'
import { examples } from './snippet'
import { broadcastError, commandLimit, unsafeLine, utf8Length } from './commandText'
import { broadcastCounts, broadcastTargets, dispatchBroadcast, terminalClosed, type Destination, type Outcome } from './broadcast'
import { broadcastFileName, broadcastReport, broadcastSummary, type BroadcastFormat } from './broadcastReport'
import { filterBroadcastTargets, updateVisibleSelection, type VisibleAction } from './broadcastTargetFilter'
import { broadcastHistoryLimit, clearBroadcastHistory, exceedsHistoryLimit, historyCommandLimit,
  historyPreview, recordBroadcast } from './broadcastHistory'

type Batch = {targets:Destination[]; rows:Outcome[]; done:boolean}

// Keep progress outside the dialog. Escape can dismiss an in-flight batch
// without losing its results or making a second send possible.
export function useBroadcast(api:Backend, controls:React.RefObject<Map<string,Controls>>) {
  const [batch,setBatch] = useState<Batch>()
  const [history,setHistory] = useState(clearBroadcastHistory)
  const sending = useRef(false)
  async function start(targets:Destination[],command:string,enter:boolean) {
    if (sending.current || batch || !targets.length || broadcastError(command)) return
    sending.current = true
    const progress = (rows:Outcome[])=>setBatch({targets,rows,done:false})
    progress([])
    const rows = await dispatchBroadcast(targets,command,enter,async (id,data,enter)=>{
      const control = controls.current.get(id)
      if (!control) throw Error(terminalClosed)
      await control.broadcast(data,enter)
    },progress)
    const {succeeded} = broadcastCounts(rows)
    setHistory(prev=>recordBroadcast(prev,command,succeeded))
    const outcomes:[string,boolean][] = rows.map(row=>[row.target.profile.id,!row.error])
    // The receipt deliberately has no text field. Audit failure cannot cause a resend.
    await api.invoke('audit_broadcast',{outcomes}).catch(()=>{})
    sending.current = false
    setBatch({targets,rows,done:true})
  }
  return {batch,start,clear:()=>{ if (batch?.done) setBatch(undefined) },
    history,clearHistory:()=>setHistory(clearBroadcastHistory())}
}

type Props = {
  api:Backend; tabs:Tab[]; current:string; close:()=>void
  broadcast:ReturnType<typeof useBroadcast>
}

function Identity({target,current}:{target:Destination;current:string}) {
  return <span className="broadcast-identity">
    <strong><bdi>{target.profile.name}</bdi>{target.id===current && <small>当前标签</small>}</strong>
    <span><bdi>{address(target.profile)}</bdi></span>
  </span>
}

function downloadReport(rows:readonly Outcome[],format:BroadcastFormat) {
  const content = broadcastReport(rows,format,address)
  const blob = format==='csv'
    ? new Blob(['\uFEFF',content],{type:'text/csv;charset=utf-8'})
    : new Blob([content],{type:'text/plain;charset=utf-8'})
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  try {
    link.href = url
    link.download = broadcastFileName(format,new Date())
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    window.setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
}

function ReportActions({batch,close}:{batch:Batch;close:()=>void}) {
  const hintId = useId()
  const [failed,setFailed] = useState(false)
  const canExport = batch.done && batch.rows.length>0
  function download(format:BroadcastFormat) {
    if (!canExport) return
    try {
      downloadReport(batch.rows,format)
      setFailed(false)
    } catch { setFailed(true) }
  }
  return <>
    <p id={hintId}>{!batch.rows.length ? '暂无广播结果，无法导出。' :
      !batch.done ? '广播完成后可导出完整报告。' :
        '报告不含广播命令。连接名、登录地址和失败原因以明文导出，请妥善保管。'}</p>
    {failed && <div className="warning" role="alert">无法发起下载，请检查下载设置后重试。</div>}
    <div className="broadcast-tools" style={{flexWrap:'wrap'}}>
      {(['txt','csv'] as const).map(format=>
        <button key={format} disabled={!canExport} aria-describedby={hintId} onClick={()=>download(format)}>
          <Icon name="download" size={14}/>导出 {format.toUpperCase()}
        </button>)}
      <span className="grow"/>
      <footer style={{marginTop:0}}><button className="primary" onClick={close}>{batch.done?'完成':'收起'}</button></footer>
    </div>
  </>
}

export function BroadcastPanel({api,tabs,current,close,broadcast}:Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const filter = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const [checked,check] = useState(new Set<string>())
  const [query,search] = useState('')
  const [command,edit] = useState('')
  const [enter,setEnter] = useState(false)
  const [review,setReview] = useState(false)
  const [notice,notify] = useState('')
  const [rejected,reject] = useState('')
  const [snippets,setSnippets] = useState<Snippet[]>([])
  const [loadFailed,setLoadFailed] = useState(false)
  const {batch,history} = broadcast
  // Review and disconnect handling always use the full tab order, even at zero matches.
  const {available,selected} = broadcastTargets(tabs,checked)
  const changed = selected.length!==checked.size
  const {visible,selectableIds,hiddenSelected} = filterBroadcastTargets(tabs,query,checked,address)
  const visibleSelected = selected.length-hiddenSelected
  const targetHint = tabs.length && !visible.length ? '没有匹配的广播目标。' :
    !available.length ? '暂无已连接的终端，请先连接服务器。' : ''
  const issue = rejected || broadcastError(command)
  const historyNotice = !issue && exceedsHistoryLimit(command)
    ? `超过 ${historyCommandLimit} 个码点，本次不记入历史。` : ''
  const summary = batch && broadcastSummary(broadcastCounts(batch.rows))
  const title = batch ? (batch.done?'广播结果':'正在广播') : review?'确认命令广播':'多终端命令广播'

  useLayoutEffect(()=>{
    const panel = dialog.current!
    panel.showModal()
    return ()=>panel.close()
  },[])
  useLayoutEffect(()=>{
    if (list.current) list.current.scrollTop = 0
  },[query])
  useLayoutEffect(()=>{
    if (!batch && changed) {
      check(new Set(selected.map(t=>t.id)))
      setReview(false)
      notify('已移除断开的目标，请重新核对。')
    }
  },[batch,changed,selected])
  useLayoutEffect(()=>{
    if (review) { cancel.current?.focus(); return }
    const field = input.current
    if (!field) return
    field.focus()
    // Text insertion can bypass paste. Inspect the original data before the
    // single-line control replaces CR/LF and loses the command boundary.
    function beforeInput(event:InputEvent) {
      if (event.data && unsafeLine(event.data)) {
        event.preventDefault()
        reject('已拒绝输入，命令不能包含换行、控制字符或双向文本控制符')
      }
    }
    field.addEventListener('beforeinput',beforeInput)
    return ()=>field.removeEventListener('beforeinput',beforeInput)
  },[review])
  useEffect(()=>{
    if (batch) return
    api.invoke('list_snippets',undefined).then(setSnippets).catch(()=>setLoadFailed(true))
  },[api,!!batch])

  function change(text:string) {
    reject('')
    edit(text)
  }
  function fill(text:string) {
    change(text)
    input.current?.focus()
  }
  function selectTargets(action:VisibleAction,ids=selectableIds) {
    check(prev=>updateVisibleSelection(prev,ids,action))
    notify('')
  }
  function submit() {
    if (!review || changed || issue || !selected.length) return
    void broadcast.start(selected,command,enter)
    edit('')
    setEnter(false)
    check(new Set())
    setReview(false)
  }
  return <dialog ref={dialog} className="broadcast-panel" aria-label={title}
    style={!batch ? {display:'flex',flexDirection:'column',paddingBlock:12} : undefined}
    onCancel={e=>{e.preventDefault();close()}}>
    <header style={!batch ? {marginBottom:6} : undefined}>
      <Icon name="broadcast" size={20}/><h2>{title}</h2>
      {api.preview && <span className="demo">演示模式</span>}
      <span className="grow"/><Button label="关闭命令广播" icon="close" onClick={close}/>
    </header>
    {batch && summary ? <>
      <div className="broadcast-summary" role="status" style={{flexWrap:'wrap'}}>
        <strong>{batch.done ? '共 '+summary.total : summary.total+' / '+batch.targets.length} 个目标</strong>
        <span className="grow"/>
        <span className="success">成功 {summary.succeeded}</span>
        <span className={summary.failed?'broadcast-failure':''}>失败 {summary.failed}</span>
        {batch.done && summary.total>0 && <strong>成功率 {summary.successPercent}%</strong>}
      </div>
      <div className="broadcast-list" aria-label="逐项发送结果">
        {batch.targets.map((target,i)=>{
          const row = batch.rows[i]
          return <div className="broadcast-row" key={target.id}>
            <Identity target={target} current={current}/>
            {!row ? <span>{i===batch.rows.length?'发送中…':'等待发送'}</span> :
              row.error ? <span className="broadcast-failure">失败 · {row.error}</span> :
                <span className="success">成功 · 已入队</span>}
          </div>
        })}
      </div>
      <p>成功表示输入已进入终端队列。请到各标签查看实际结果。{!batch.done && '关闭面板不会中止已确认的广播。'}</p>
      <ReportActions batch={batch} close={close}/>
    </> : review ? <>
      <div className="broadcast-summary"><strong>已选 {selected.length} 个目标</strong>
        <span className="grow"/><strong>发送后回车 · {enter?'是':'否'}</strong></div>
      <div className="broadcast-list" aria-label="确认目标">
        {selected.map(target=><div className="broadcast-row" key={target.id}>
          <Identity target={target} current={current}/>
        </div>)}
      </div>
      <code className="broadcast-command">{command}</code>
      <p className="broadcast-caution" role="alert">请勿广播密码、密钥或其他秘密。
        {enter?'命令会在每台目标主机立即执行，包括输入行中已有的内容。':'只填入光标位置，不发送回车。交互程序仍可能立即响应。'}
        请确认每个终端都在等待输入命令。{historyNotice}</p>
      <footer key="review">
        <button className={enter?'remove':'primary'} disabled={changed}
          onClick={e=>{if (e.detail<=1) submit()}}>确认发送</button>
        <button ref={cancel} onClick={()=>setReview(false)}>取消</button>
      </footer>
    </> : <>
      <div className="broadcast-summary" id="broadcast-target-summary" role="status" style={{flexWrap:'wrap',marginBottom:6}}>
        <strong>可选 {available.length} 个目标</strong>
        <span>可见 {visible.length} / {tabs.length}</span><span className="grow"/>
        <span className="success">已选 {selected.length}</span>
        <span style={hiddenSelected ? {color:'var(--amber)'} : undefined}>
          隐藏已选 {hiddenSelected}{hiddenSelected>0 && '（确认后也会发送）'}
        </span>
      </div>
      <div className="broadcast-tools" style={{flexWrap:'wrap',margin:'0 0 6px',gap:5}}>
        <input ref={filter} type="text" role="searchbox" aria-label="筛选广播目标" placeholder="筛选连接名或登录地址"
          title="按连接名或登录地址筛选，多个关键词用空格分隔"
          autoComplete="off" spellCheck={false} style={{flex:'1 1 160px',margin:0,padding:'4px 8px'}}
          value={query} onChange={e=>search(e.target.value)}/>
        {query && <Button label="清除目标筛选" icon="close" onClick={()=>{search('');filter.current?.focus()}}/>}
        <div className="process-tools" role="group" aria-label="仅操作可见的已连接标签" style={{margin:0}}>
          <button disabled={visibleSelected===selectableIds.length} onClick={()=>selectTargets('select')}>全选可见</button>
          <button disabled={!selectableIds.length} onClick={()=>selectTargets('invert')}>反选可见</button>
          <button disabled={!visibleSelected} onClick={()=>selectTargets('clear')}>清空可见勾选</button>
        </div>
      </div>
      {!!visible.length && <div className="broadcast-list" ref={list} role="group" aria-label="选择广播目标"
        style={{minHeight:58}}>
        {visible.map(target=>{
          const live = target.phase==='live'
          return <label key={target.id} className="check broadcast-row">
            <input type="checkbox" disabled={!live} checked={live && checked.has(target.id)}
              onChange={()=>selectTargets('invert',[target.id])}/>
            <Identity target={target} current={current}/>
            <span>{live?'已连接':target.phase==='opening'?'连接中…':'已断开'}</span>
          </label>
        })}
      </div>}
      {(notice || targetHint) && <p className={notice?'broadcast-caution':'hint'} role="status"
        style={{padding:'3px 8px',marginTop:6}}>{notice}{targetHint}</p>}
      <div className="broadcast-tools" style={{marginTop:6,flexWrap:'wrap',gap:6}}>
        <label htmlFor="broadcast-input">单行命令</label><span>{utf8Length(command)} / {commandLimit} 字节</span>
        <select aria-label="从片段填入" style={{flex:'1 1 120px',minWidth:0}} value="" onChange={e=>{
          const row = [...examples,...snippets][Number(e.target.value)]
          if (row) fill(row.command)
        }}>
          <option value="" disabled>从片段填入…</option>
          <optgroup label="内置巡检示例">{examples.map((s,i)=><option key={i} value={i}>{s.name}</option>)}</optgroup>
          {!!snippets.length && <optgroup label="我的片段">{snippets.map((s,i)=>
            <option key={s.id} value={examples.length+i}>{s.name}</option>)}</optgroup>}
        </select>
        <select aria-label="从历史填入" title={`仅填入命令，不发送。内存中最多保留 ${broadcastHistoryLimit} 条。`}
          style={{flex:'1 1 120px',minWidth:0}} value="" autoComplete="off" disabled={!history.length}
          onChange={e=>{
            const text = history[e.currentTarget.selectedIndex-1]
            if (text!==undefined) fill(text)
          }}>
          <option value="" disabled>{history.length ? `从历史填入 (${history.length})` : '暂无历史'}</option>
          {history.map((text,i)=><option key={i} value={i}>{i+1}. {historyPreview(text)}</option>)}
        </select>
        <button type="button" disabled={!history.length} onClick={()=>{
          broadcast.clearHistory()
          input.current?.focus()
        }}>清空历史</button>
      </div>
      {loadFailed && <p>个人片段读取失败，仍可手动输入。</p>}
      <input id="broadcast-input" ref={input} type="text" spellCheck={false} autoComplete="off"
        autoCapitalize="off" autoCorrect="off" placeholder="例如 uptime" value={command}
        onChange={e=>change(e.target.value)} aria-invalid={!!issue && !!(command || rejected)}
        onPaste={e=>{
          // A text input silently removes CR/LF. Check the original clipboard first.
          const text = e.clipboardData.getData('text/plain')
          if (unsafeLine(text)) {
            e.preventDefault()
            reject('已拒绝粘贴，命令不能包含换行、控制字符或双向文本控制符')
          }
        }}
        onDrop={e=>{e.preventDefault();reject('请用粘贴或手动输入单行命令')}}/>
      {issue && (command || rejected) && <div className="warning" role="alert">{issue}</div>}
      <p>当前标签也需勾选。仅在确认后发送。请勿广播密码、密钥等秘密。
        <span role="status" style={historyNotice ? {color:'var(--amber)'} : undefined}>
          {historyNotice || '历史仅保留在内存中。'}
        </span>
      </p>
      <footer key="draft" style={{marginTop:8,flexWrap:'wrap'}}>
        <label className="check"><input type="checkbox" checked={enter} onChange={e=>setEnter(e.target.checked)}/>发送后回车</label>
        <span className="grow"/>
        <button onClick={close}>取消</button>
        <button className="primary" aria-describedby="broadcast-target-summary"
          disabled={!selected.length || !!issue || changed} onClick={()=>setReview(true)}>核对并发送</button>
      </footer>
    </>}
  </dialog>
}
