import { useCallback, useEffect, useRef, useState } from 'react'
import type { Backend, Commands } from './api'
import { snapshotAge } from './snapshotAge'

export type SnapshotProps = {api:Backend; sessionId:string; visible:boolean}

// App keys the panels by live session. Hiding a panel keeps its last
// successful snapshot and pending request. Disconnecting unmounts it.
type SnapshotCommand = 'list_services'|'list_processes'|'list_containers'|'list_ports'|'list_filesystems'|'list_interfaces'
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
      update({rows,time:new Date()})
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
  return {snapshot,busy,error,refresh}
}

export function SnapshotTime({time,busy}:{time:Date; busy:boolean}) {
  const [,tick] = useState(0)
  useEffect(()=>{
    if (busy) return
    const timer = window.setInterval(()=>tick(n=>n+1),30_000)
    return ()=>window.clearInterval(timer)
  },[busy])

  // Read the clock again after a failed refresh, even if the timestamp stayed the same.
  const age = busy ? null : snapshotAge(time,new Date())
  return <div className="snapshot-time" style={{display:'flex',flexWrap:'wrap',justifyContent:'center',overflowWrap:'anywhere'}}>
    <span role="status">
      {busy ? '正在刷新…' : !age ? '最后刷新时间未知' : <>最后刷新 <time dateTime={time.toISOString()} title={time.toLocaleString('zh-CN')}>
        {time.toLocaleTimeString('zh-CN',{hour12:false})}</time></>}
    </span>
    {age && <span>（{age.label}）</span>}
    {age?.freshness==='stale' && <span style={{color:'var(--amber)'}}>快照已陈旧，请手动刷新</span>}
  </div>
}
