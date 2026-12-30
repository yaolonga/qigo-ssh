import { useEffect, useMemo, useRef, useState } from 'react'
import type { ContainerRow } from './api'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { containerFilters, containerList, type ContainerFilter } from './containerList'
import {
  allContainerFilters, containerHealthCounts, containerHealthFilters, filterContainerHealth, type ContainerHealthFilter,
} from './containerHealth'
import { containerCsv, containerFileName, containerSummary } from './containerExport'
import { containerColumns, nextSort, sortContainers, type ContainerColumn, type ContainerSort } from './containerSort'

const groups = Object.keys(containerFilters) as ContainerFilter[]
const healthOptions = Object.keys(containerHealthFilters) as ContainerHealthFilter[]
const columns = Object.keys(containerColumns) as ContainerColumn[]

function downloadContainers(matches:readonly ContainerRow[]) {
  const blob = new Blob(['\uFEFF',containerCsv(matches)],{type:'text/csv;charset=utf-8'})
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  try {
    link.href = url
    link.download = containerFileName(new Date())
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    window.setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
}

export function Containers(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_containers')
  const [filters,setFilters] = useState(allContainerFilters)
  const {query,group,health} = filters
  const [sort,order] = useState<ContainerSort>(null)
  const [downloadFailed,setDownloadFailed] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const healthCounts = useMemo(()=>containerHealthCounts(snapshot?.rows ?? []),[snapshot])
  const {counts,matches:filtered} = useMemo(()=>containerList(snapshot?.rows ?? [],query,group),[snapshot,query,group])
  const matches = useMemo(()=>sortContainers(filterContainerHealth(filtered,health),sort),[filtered,health,sort])
  useEffect(()=>{
    list.current?.scrollTo(0,0)
    setDownloadFailed(false)
  },[group,health,query,sort,snapshot])
  if (!props.visible) return null
  const summary = containerSummary(counts)
  function clearFilters() {
    setFilters(allContainerFilters)
    input.current?.focus()
  }
  function download() {
    if (!matches.length) return
    try {
      downloadContainers(matches)
      setDownloadFailed(false)
    } catch { setDownloadFailed(true) }
  }
  return <section className="containers" aria-label="Docker 容器状态" aria-busy={busy}>
    <div className="metric-heading" style={{gap:4,paddingInline:6}}>
      <Icon name="box" size={17}/><h2>Docker 容器</h2><small>只读</small>
      <span className="grow"/>
      {snapshot && <button type="button" aria-label="导出 CSV" disabled={!matches.length} onClick={download}
        title={matches.length?'按列表顺序导出当前筛选结果为 CSV':'没有可导出的容器'} style={{paddingInline:2,gap:3}}>
        <Icon name="download" size={14}/>CSV
      </button>}
      <Button label="刷新容器状态" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert" style={{lineHeight:1.2,paddingBlock:2}}>
      查询失败，{error}{snapshot && '。仍显示上次结果。'}
    </div>}
    {!snapshot && busy && <div className="hint">正在读取容器列表…</div>}
    {snapshot && <>
      <div className="container-counts" role="group" aria-label="筛选容器状态"
        style={{lineHeight:1.2,paddingBlock:3}}>
        {groups.map(key=><button key={key} className={key} aria-pressed={group===key}
          title={'显示'+containerFilters[key]+'容器'} onClick={()=>setFilters({...filters,group:key})}>
          <b style={{lineHeight:1.1}}>{summary[key].count}</b>{containerFilters[key]}<br/>
          <small>{summary[key].percent}%</small>
        </button>)}
      </div>
      <div className="service-filter snapshot-tools" style={{margin:'0 6px',gap:4}}>
        <label className="search" style={{paddingInline:4,gap:4}}>
          <Icon name="search" size={14}/>
          <input ref={input} type="search" aria-label="搜索容器名称、镜像或 ID" placeholder="名称/镜像/ID"
            autoComplete="off" spellCheck={false} maxLength={512} value={query}
            onChange={e=>setFilters({...filters,query:e.target.value})}/>
        </label>
        <select aria-label="筛选容器健康状态" title="按状态说明筛选，计数取完整快照。无健康检查表示未显示健康标记。"
          style={{padding:'0 2px',alignSelf:'stretch',maxWidth:'55%'}} value={health}
          onChange={e=>setFilters({...filters,health:e.target.value as ContainerHealthFilter})}>
          {healthOptions.map(key=><option key={key} value={key}>{containerHealthFilters[key]} {healthCounts[key]}</option>)}
        </select>
      </div>
      <div className="container-summary container-order">
        <div style={{lineHeight:1.3}}>
          <span role="status">{downloadFailed ? `${matches.length} / ${counts.all}` : `显示 ${matches.length} / 共 ${counts.all} 个`}</span>
          {downloadFailed && <div role="alert" style={{color:'var(--error)'}}
            title="无法发起 CSV 下载，请检查浏览器下载设置。">CSV 下载失败</div>}
        </div>
        <div className="range" role="group" aria-label="容器排序">
          <button type="button" aria-pressed={sort===null} disabled={!matches.length}
            title="恢复默认排序，运行中优先，组内按名称升序" onClick={()=>order(null)}>默认</button>
          {columns.map(column=>{
            const active = sort?.column===column
            const next = nextSort(sort,column)
            return <button type="button" key={column} data-sort={column} aria-pressed={active}
              aria-label={containerColumns[column]+(active ? (sort.descending?'降序':'升序') : '')} disabled={!matches.length}
              title={'按'+containerColumns[column]+(next.descending?'降序':'升序')+'排列'}
              onClick={()=>order(next)}>{containerColumns[column]}{active && (sort.descending?' ↓':' ↑')}</button>
          })}
        </div>
      </div>
      <ul className="container-list" aria-label="容器列表" ref={list}>
        {!matches.length && <li className="hint">
          {counts.all?'没有匹配的容器':'暂无容器'}，无法导出 CSV
          {(query || group!=='all' || health!=='all') && <button type="button" className="reset-filters"
            title="清除关键词、容器状态和健康状态筛选" onClick={clearFilters}>清除筛选</button>}
        </li>}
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
