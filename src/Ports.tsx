import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { portFilters, portList, type PortFilter } from './portList'

const filters = Object.keys(portFilters) as PortFilter[]

export function Ports(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_ports')
  const [query,search] = useState('')
  const [filter,select] = useState<PortFilter>('all')
  const list = useRef<HTMLUListElement>(null)
  const {counts,matches} = useMemo(()=>portList(snapshot?.rows ?? [],query,filter),[snapshot,query,filter])
  useEffect(()=>{ list.current?.scrollTo(0,0) },[filter,query,snapshot])
  if (!props.visible) return null
  return <section className="ports" aria-label="监听端口" aria-busy={busy}>
    <div className="metric-heading">
      <Icon name="globe" size={17}/><h2>监听端口</h2><small>只读</small>
      <span className="grow"/>
      <Button label="刷新监听端口" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert">查询失败，{error}{snapshot && '。仍显示上次结果。'}</div>}
    {!snapshot && busy && <div className="hint">正在读取监听端口…</div>}
    {snapshot && <>
      <div className="port-counts" role="group" aria-label="筛选协议">
        {filters.map(key=><button key={key} className={key} aria-pressed={filter===key}
          title={'显示'+portFilters[key]+'监听套接字'} onClick={()=>select(key)}>
          <b>{counts[key]}</b>{portFilters[key]}
        </button>)}
      </div>
      <label className="search">
        <Icon name="search"/>
        <input type="search" aria-label="搜索端口、地址或进程名" placeholder="搜索端口、地址或进程名"
          autoComplete="off" spellCheck={false} maxLength={255} value={query} onChange={e=>search(e.target.value)}/>
      </label>
      <div className="port-summary">
        <span role="status">显示 {matches.length} / 共 {counts.all} 项</span>
        <span>协议 · 端口升序</span>
      </div>
      <ul className="port-list" aria-label="监听套接字" ref={list}>
        {!matches.length && <li className="hint">{counts.all?'没有匹配的监听端口':'暂无监听端口'}</li>}
        {matches.map((row,i)=><li className="port-row" key={i}>
          <div className="endpoint">
            <span className={row.protocol}>{portFilters[row.protocol]}</span>
            <strong title="本地端口">{row.port}</strong>
            <code title="本地地址">{row.address}</code>
          </div>
          {row.processes.length ? row.processes.map((p,j)=>
            <div className="port-owner" key={j}><bdi>{p.name}</bdi><span>PID {p.pid}</span></div>
          ) : <p>进程不可见（可能权限不足）</p>}
        </li>)}
      </ul>
      <SnapshotTime time={snapshot.time} busy={busy}/>
    </>}
  </section>
}
