import { useCallback, useEffect, useId, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import type { Backend, Commands } from './api'
import { Button, Icon } from './Icon'
import { snapshotAge } from './snapshotAge'
import { snapshotSummary, snapshotSummaryText, type SnapshotBlock, type SnapshotBlocks, type SnapshotCommand } from './snapshotSummary'

export type SnapshotProps = {api:Backend; sessionId:string; visible:boolean}

// The existing footers receive just the Date and busy flag. Associate the
// actual Date object (never its millisecond value) with the owning session.
// Journal timestamps are independent and deliberately have no owner here.
type Session = Pick<SnapshotProps,'api'|'sessionId'>
const owners = new WeakMap<Date,Session>()
const sessions = new WeakMap<Backend,Map<string,SnapshotBlocks>>()
const listeners = new Set<()=>void>()

function subscribe(notify:()=>void) {
  listeners.add(notify)
  return ()=>{listeners.delete(notify)}
}

function publish(api:Backend, sessionId:string, command:SnapshotCommand, block?:SnapshotBlock) {
  let reports = sessions.get(api)
  if (!reports) {
    reports = new Map()
    sessions.set(api,reports)
  }
  const next = {...reports.get(sessionId)}
  if (block) next[command] = block
  else delete next[command]
  if (Object.keys(next).length) reports.set(sessionId,next)
  else reports.delete(sessionId)
  for (const notify of listeners) notify()
}

// App keys the panels by live session. Hiding a panel keeps its last
// successful snapshot and pending request. Disconnecting unmounts it.
export function useSessionSnapshot<K extends SnapshotCommand>(
  {api,sessionId,visible}:SnapshotProps, command:K,
) {
  const [snapshot,update] = useState<{rows:Commands[K][1]; time:Date}>()
  const [busy,wait] = useState(false)
  const [error,warn] = useState('')
  const requested = useRef(false)
  const pending = useRef(false)
  const refresh = useCallback(async()=>{
    if (pending.current) return
    requested.current = true
    pending.current = true
    wait(true)
    warn('')
    try {
      const rows = await api.invoke(command,{sessionId})
      const time = new Date()
      owners.set(time,{api,sessionId})
      update({rows,time})
    } catch (e) {
      warn((e instanceof Error ? e.message : String(e)) || '查询失败，请手动刷新')
    } finally {
      pending.current = false
      wait(false)
    }
  },[api,command,sessionId])
  useEffect(()=>{
    if (visible && !requested.current) void refresh()
  },[visible,refresh])
  // Publish committed hook state only. A late reply after disconnect cannot
  // repopulate a new session, even if the same ID is used again.
  useLayoutEffect(()=>{
    publish(api,sessionId,command,{count:snapshot?.rows.length,time:snapshot?.time,busy,failed:!!error})
  },[api,sessionId,command,snapshot,busy,error])
  useLayoutEffect(()=>()=>publish(api,sessionId,command),[api,sessionId,command])
  return {snapshot,busy,error,refresh}
}

function SnapshotDialog({api,sessionId,tick,close}:Session & {tick:()=>void; close:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const [copying,setCopying] = useState(false)
  const [notice,report] = useState('')
  const blocks = useSyncExternalStore(subscribe,()=>sessions.get(api)?.get(sessionId))
  const summary = snapshotSummary(blocks ?? {},new Date())
  const {sections,received,total,withData,empty,freshness,missing,issues} = summary
  useLayoutEffect(()=>{
    const panel = dialog.current!
    panel.showModal()
    return ()=>panel.close()
  },[])
  async function copy() {
    if (copying) return
    // Crossed a threshold between timer ticks? Refresh the footer and dialog
    // even when two immediately resolved writes would show the same receipt.
    tick()
    setCopying(true)
    report('')
    try {
      const text = snapshotSummaryText(snapshotSummary(blocks ?? {},new Date()))
      if (!api.preview) await navigator.clipboard.writeText(text)
      report(api.preview ? '已模拟复制，未写入系统剪贴板' : '已复制会话快照汇总')
    } catch {
      report('无法写入剪贴板，请检查权限后重试')
    } finally {
      setCopying(false)
    }
  }
  return <dialog ref={dialog} aria-labelledby={title} onCancel={e=>{e.preventDefault(); close()}}
    style={{width:'min(460px,94vw)',maxHeight:'90vh',padding:'14px 18px',textAlign:'left',fontSize:13,lineHeight:1.5,overflow:'auto'}}>
    <header style={{marginBottom:8}}>
      <h2 id={title}>会话快照汇总</h2><Button label="关闭" icon="close" onClick={close}/>
    </header>
    <strong>已获取 {received}/{total} · 有数据 {withData} · 空列表 {empty}</strong>
    <div className="container-summary" style={{margin:'4px 0 8px',justifyContent:'flex-start',gap:'2px 12px'}}>
      <span>新鲜 {freshness.fresh}</span><span>一般 {freshness.normal}</span>
      <span>陈旧 {freshness.stale}</span><span>时间未知 {freshness.unknown}</span>
    </div>
    <dl style={{display:'grid',gridTemplateColumns:'auto minmax(0,1fr)',gap:'5px 12px',
      margin:0,padding:10,background:'var(--input)',borderRadius:6,userSelect:'text',overflowWrap:'anywhere'}}>
      {sections.map(({command,name,grade,detail})=><div key={command} style={{display:'contents'}}>
        <dt>{name}</dt>
        <dd style={{margin:0,color:grade==='stale' ? 'var(--amber)' : undefined}}>{detail}</dd>
      </div>)}
    </dl>
    <p style={{margin:'8px 0 0'}}>缺失区块：{missing.join('、') || '无'}</p>
    <p style={{margin:0,color:issues.length ? 'var(--amber)' : undefined}}>异常区块：{issues.join('、') || '无'}</p>
    <p style={{margin:'4px 0'}}>按各列表上次成功返回的全部结果统计。打开对应面板可读取或刷新。</p>
    <footer style={{marginTop:8,flexWrap:'wrap'}}>
      <span role="status" style={{flex:'1 1 150px',overflowWrap:'anywhere'}}>{notice}</span>
      <button type="button" className="primary" disabled={copying} onClick={()=>void copy()}>
        <Icon name="copy"/>{copying ? '正在复制…' : '复制摘要'}
      </button>
    </footer>
  </dialog>
}

export function SnapshotTime({time,busy}:{time:Date; busy:boolean}) {
  const [,tick] = useReducer(n=>n+1,0)
  const [open,show] = useState(false)
  const owner = owners.get(time)
  useEffect(()=>{
    if (busy) return
    const timer = window.setInterval(tick,30_000)
    return ()=>window.clearInterval(timer)
  },[busy])

  // Read the clock again after a failed refresh, even if the timestamp stayed the same.
  const age = busy ? null : snapshotAge(time,new Date())
  return <div className="snapshot-time" style={{display:'flex',flexWrap:'wrap',alignItems:'center',
    justifyContent:'center',overflowWrap:'anywhere',fontSize:owner ? 11 : undefined,padding:owner ? '1px 4px' : undefined}}>
    <span role="status">
      {busy ? '正在刷新…' : !age ? '最后刷新时间未知' : <>最后刷新 <time dateTime={time.toISOString()} title={time.toLocaleString('zh-CN')}>
        {time.toLocaleTimeString('zh-CN',{hour12:false})}</time></>}
    </span>
    {age && <span>（{age.label}）</span>}
    {owner && !busy && <button type="button" aria-label="会话快照汇总" title="会话快照汇总" aria-haspopup="dialog"
      style={{color:'var(--teal)',padding:'0 3px',minHeight:18}} onClick={()=>show(true)}>汇总</button>}
    {age?.freshness==='stale' && <span style={{color:'var(--amber)'}}>快照已陈旧，请手动刷新</span>}
    {open && owner && <SnapshotDialog {...owner} tick={tick} close={()=>show(false)}/>}
  </div>
}
