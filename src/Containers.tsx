import { useEffect, useMemo, useRef, useState } from 'react'
import type { ContainerRow } from './api'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { containerFilters, containerList, type ContainerFilter } from './containerList'
import { containerCsv, containerFileName, containerSummary } from './containerExport'
import { containerColumns, nextSort, sortContainers, type ContainerColumn, type ContainerSort } from './containerSort'

const filters = Object.keys(containerFilters) as ContainerFilter[]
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
  const [query,search] = useState('')
  const [filter,select] = useState<ContainerFilter>('all')
  const [sort,order] = useState<ContainerSort>(null)
  const [downloadFailed,setDownloadFailed] = useState(false)
  const list = useRef<HTMLUListElement>(null)
  const {counts,matches:filtered} = useMemo(()=>containerList(snapshot?.rows ?? [],query,filter),[snapshot,query,filter])
  const matches = useMemo(()=>sortContainers(filtered,sort),[filtered,sort])
  useEffect(()=>{
    list.current?.scrollTo(0,0)
    setDownloadFailed(false)
  },[filter,query,sort,snapshot])
  if (!props.visible) return null
  const summary = containerSummary(counts)
  const sortLabel = sort ? containerColumns[sort.column]+(sort.descending?'降序':'升序') : '运行优先 · 名称升序'
  function download() {
    if (!matches.length) return
    try {
      downloadContainers(matches)
      setDownloadFailed(false)
    } catch { setDownloadFailed(true) }
  }
  return <section className="containers" aria-label="Docker 容器状态" aria-busy={busy}>
    <div className="metric-heading">
      <Icon name="box" size={17}/><h2>Docker 容器</h2><small>只读</small>
      <span className="grow"/>
      <Button label="刷新容器状态" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert">查询失败，{error}{snapshot && '。仍显示上次结果。'}</div>}
    {downloadFailed && <div className="warning" role="alert">无法发起 CSV 下载，请检查浏览器下载设置。</div>}
    {!snapshot && busy && <div className="hint">正在读取容器列表…</div>}
    {snapshot && <>
      <div className="container-counts" role="group" aria-label="筛选容器状态"
        style={{lineHeight:1.2,paddingBlock:4}}>
        {filters.map(key=><button key={key} className={key} aria-pressed={filter===key}
          title={'显示'+containerFilters[key]+'容器'} onClick={()=>select(key)}>
          <b>{summary[key].count}</b>{containerFilters[key]}<br/>
          <small>{summary[key].percent}%</small>
        </button>)}
      </div>
      <div className="container-summary" style={{marginBlock:0}}>
        <label className="search" style={{margin:0,flex:'1 1 12em',minWidth:0}}>
          <Icon name="search"/>
          <input type="search" aria-label="搜索容器名称、镜像或 ID" placeholder="搜索名称、镜像或 ID"
            autoComplete="off" spellCheck={false} maxLength={512} value={query} onChange={e=>search(e.target.value)}/>
        </label>
        <button type="button" aria-label="导出 CSV" disabled={!matches.length} onClick={download}
          title={matches.length?'按列表顺序导出当前筛选结果为 CSV':'没有可导出的容器'} style={{paddingInline:4,gap:4}}>
          <Icon name="download" size={14}/>CSV
        </button>
      </div>
      <div className="container-summary">
        <span role="status">显示 {matches.length} / 共 {counts.all} 个</span>
        <span>{sortLabel}</span>
        <div className="range" role="group" aria-label="容器排序" style={{flexBasis:'100%',margin:0}}>
          <button type="button" aria-pressed={sort===null} disabled={!matches.length}
            title="恢复默认排序，运行中优先，组内按名称升序" onClick={()=>order(null)}>默认</button>
          {columns.map(column=>{
            const active = sort?.column===column
            const next = nextSort(sort,column)
            return <button type="button" key={column} data-sort={column} aria-pressed={active}
              aria-label={active?sortLabel:containerColumns[column]} disabled={!matches.length}
              title={'按'+containerColumns[column]+(next.descending?'降序':'升序')+'排列'}
              onClick={()=>order(next)}>{containerColumns[column]}{active && (sort.descending?' ↓':' ↑')}</button>
          })}
        </div>
      </div>
      <ul className="container-list" aria-label="容器列表" ref={list}>
        {!matches.length && <li className="hint">{counts.all?'没有匹配的容器':'暂无容器'}，无法导出 CSV</li>}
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
