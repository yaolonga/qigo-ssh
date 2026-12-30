import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { containerFilters, containerList, type ContainerFilter } from './containerList'

const filters = Object.keys(containerFilters) as ContainerFilter[]

export function Containers(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_containers')
  const [query,search] = useState('')
  const [filter,select] = useState<ContainerFilter>('all')
  const list = useRef<HTMLUListElement>(null)
  const {counts,matches} = useMemo(()=>containerList(snapshot?.rows ?? [],query,filter),[snapshot,query,filter])
  useEffect(()=>{ list.current?.scrollTo(0,0) },[filter,query,snapshot])
  if (!props.visible) return null
  return <section className="containers" aria-label="Docker 容器状态" aria-busy={busy}>
    <div className="metric-heading">
      <Icon name="box" size={17}/><h2>Docker 容器</h2><small>只读</small>
      <span className="grow"/>
      <Button label="刷新容器状态" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert">查询失败，{error}{snapshot && '。仍显示上次结果。'}</div>}
    {!snapshot && busy && <div className="hint">正在读取容器列表…</div>}
    {snapshot && <>
      <div className="container-counts" role="group" aria-label="筛选容器状态">
        {filters.map(key=><button key={key} className={key} aria-pressed={filter===key}
          title={'显示'+containerFilters[key]+'容器'} onClick={()=>select(key)}>
          <b>{counts[key]}</b>{containerFilters[key]}
        </button>)}
      </div>
      <label className="search">
        <Icon name="search"/>
        <input type="search" aria-label="搜索容器名称、镜像或 ID" placeholder="搜索名称、镜像或 ID"
          autoComplete="off" spellCheck={false} maxLength={512} value={query} onChange={e=>search(e.target.value)}/>
      </label>
      <div className="container-summary">
        <span role="status">显示 {matches.length} / 共 {counts.all} 个</span>
        <span>运行优先 · 名称升序</span>
      </div>
      <ul className="container-list" aria-label="容器列表" ref={list}>
        {!matches.length && <li className="hint">{counts.all?'没有匹配的容器':'暂无容器'}</li>}
        {matches.map(row=><li key={row.id} className="container-row">
          <div><strong>{row.name}</strong><span className={row.group}>{containerFilters[row.group]}</span></div>
          <code title="容器 ID · 运行状态">{row.id} · {row.state}</code>
          <dl>
            <dt>镜像</dt><dd><bdi>{row.image}</bdi></dd>
            <dt>状态</dt><dd><bdi>{row.status}</bdi></dd>
            <dt>创建</dt><dd><bdi>{row.createdAt}</bdi></dd>
            <dt>端口</dt><dd><bdi>{row.ports || '无'}</bdi></dd>
          </dl>
        </li>)}
      </ul>
      <SnapshotTime time={snapshot.time} busy={busy}/>
    </>}
  </section>
}
