import { useRef, useState } from 'react'
import { routeFor, type Backend, type Profile, type Reachability } from './api'
import { Icon } from './Icon'

type Check = {
  phase:'queued' | 'running' | 'done'
  time?:Date
  result?:Reachability
  failure?:string
}

export function useReachability(api:Backend, index:Map<string,Profile>) {
  const [checks,setChecks] = useState(new Map<string,Check>())
  const [busy,setBusy] = useState(false)
  const pending = useRef(new Set<string>())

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
    <span className="health-status"><Icon name="pulse" size={13}/>{text}</span>
    {check?.time ? <time dateTime={check.time.toISOString()}>
      {check.time.toLocaleTimeString('zh-CN',{hour12:false})}
    </time> : !pending && <span>检测</span>}
    {check?.failure && !pending && <span className="health-scope">{check.failure}</span>}
  </button>
}
