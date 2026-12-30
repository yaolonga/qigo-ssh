import { useEffect, useMemo, useRef, useState } from 'react'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { Button, Icon } from './Icon'
import { serviceFilters, serviceList, serviceState, type ServiceFilter } from './serviceList'

export function Services(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_services')
  const [query,search] = useState('')
  const [filter,select] = useState<ServiceFilter>('all')
  const list = useRef<HTMLUListElement>(null)
  useEffect(()=>{ list.current?.scrollTo(0,0) },[filter,query,snapshot])
  const {counts,matches} = useMemo(()=>serviceList(snapshot?.rows ?? [],query,filter),[snapshot,query,filter])
  if (!props.visible) return null
  return <section className="services" aria-label="systemd 服务状态" aria-busy={busy}>
    <div className="metric-heading">
      <Icon name="server" size={17}/><h2>systemd</h2><small>只读</small>
      <span className="grow"/>
      <Button label="刷新服务状态" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert">{error}{snapshot && '。仍显示上次结果。'}</div>}
    {!snapshot && busy && <div className="hint">正在读取服务列表…</div>}
    {snapshot && <>
      <div className="service-counts">
        <div><b>{counts.all}</b>服务总数</div>
        <div className="running"><b>{counts.running}</b>运行中</div>
        <div className="failed"><b>{counts.failed}</b>失败</div>
      </div>
      <label className="search">
        <Icon name="search"/>
        <input type="search" aria-label="搜索服务名称或描述" placeholder="搜索服务名称或描述"
          maxLength={256} value={query} onChange={e=>search(e.target.value)}/>
      </label>
      <div className="service-filter">
        <select aria-label="筛选服务状态" value={filter} onChange={e=>select(e.target.value as ServiceFilter)}>
          {Object.entries(serviceFilters).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select>
        <span role="status">显示 {matches.length} 项</span>
      </div>
      <ul className="service-list" aria-label="服务列表" ref={list}>
        {!matches.length && <li className="hint">{counts.all?'没有匹配的服务':'暂无服务'}</li>}
        {matches.map(unit=>{
          const state = serviceState(unit)
          return <li key={unit.name} className="service-row">
            <div><strong>{unit.name}</strong><span className={state}>{serviceFilters[state]}</span></div>
            <code title="加载状态 / 活动状态 / 子状态">{unit.load} / {unit.active} / {unit.sub}</code>
            {unit.description && <p dir="auto">{unit.description}</p>}
          </li>
        })}
      </ul>
      <SnapshotTime time={snapshot.time} busy={busy}/>
    </>}
  </section>
}
