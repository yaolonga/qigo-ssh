import { useEffect, useMemo, useRef, useState } from 'react'
import type { ContainerRow } from './api'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { containerFilters, type ContainerFilter } from './containerList'
import { containerHealthFilters, type ContainerHealthFilter } from './containerHealth'
import {
  allSummaryFilters, filterSummaryContainers, healthOptionKey, mappingLabels, summarizeContainers,
  type ContainerSummaryFilters,
} from './containerSummary'
import { containerCsv, containerFileName, containerSummary } from './containerExport'
import { containerColumns, nextSort, sortContainers, type ContainerColumn, type ContainerSort } from './containerSort'

const groups = Object.keys(containerFilters) as ContainerFilter[]
const healthOptions = Object.keys(containerHealthFilters) as ContainerHealthFilter[]
const groupColumns = groups.filter(key=>key!=='all')
const healthRows = healthOptions.filter(key=>key!=='all')
const mappingOptions = Object.keys(mappingLabels) as ContainerSummaryFilters['mapping'][]
const columns = Object.keys(containerColumns) as ContainerColumn[]
const selectStyle = {minWidth:0,height:26,padding:'0 2px',fontSize:11.5,textOverflow:'ellipsis'}
// Override the shared file table's column widths and sticky row headers.
const cellStyle = {padding:1,height:26,width:'auto',minWidth:0}
const repoPrefix = 'repo:'

function pairLabel(state:string,health:ContainerHealthFilter) {
  return (state || '未知状态')+' × '+containerHealthFilters[health]
}

function CombinationTable({summary,filters,choose}:{
  summary:ReturnType<typeof summarizeContainers>
  filters:ContainerSummaryFilters
  choose:(filters:ContainerSummaryFilters)=>void
}) {
  const heading = useRef<HTMLElement>(null)
  return <details className="inventory-summary">
    <summary ref={heading} style={{padding:'3px 6px',gap:3,overflowWrap:'anywhere'}}
      title="完整快照。点表内数字同时选择运行分组和健康档位。">
      <Icon name="down" size={14}/>状态 × 健康
      <span style={{marginLeft:'auto'}}>有映射 {summary.mappings.mapped} · 无映射 {summary.mappings.unmapped}</span>
    </summary>
    <table aria-label="完整快照的运行分组与健康档位" style={{width:'100%',tableLayout:'fixed',
      textAlign:'center',fontVariantNumeric:'tabular-nums',overflowWrap:'anywhere'}}>
      <thead><tr>
        <th scope="col" style={{...cellStyle,width:'33%'}}>健康档位</th>
        {groupColumns.map(group=><th scope="col" key={group} style={cellStyle}>{containerFilters[group]}</th>)}
      </tr></thead>
      <tbody>{healthRows.map(health=><tr key={health}>
        <th scope="row" style={{...cellStyle,position:'static'}}>{containerHealthFilters[health]}</th>
        {groupColumns.map(group=>{
          const count = summary.groups[group][health]
          const active = filters.state===null && filters.group===group && filters.health===health
          return <td key={group} style={cellStyle}>
            <button type="button" aria-pressed={active}
              aria-label={containerFilters[group]+' × '+containerHealthFilters[health]+' '+count+' 个'}
              style={{width:'100%',padding:0,minHeight:24,scrollMarginTop:28,background:active?'var(--selected)':'var(--tray)',
                color:active?'var(--teal)':'var(--label)'}}
              onClick={()=>{
                choose({...filters,group,health,state:null})
                heading.current?.closest('details')?.removeAttribute('open')
                heading.current?.focus()
              }}>{count}</button>
          </td>
        })}
      </tr>)}</tbody>
    </table>
  </details>
}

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
  const [filters,setFilters] = useState(allSummaryFilters)
  const {query,group,health,state,repository,mapping} = filters
  const [sort,order] = useState<ContainerSort>(null)
  const [downloadFailed,setDownloadFailed] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const full = useMemo(()=>summarizeContainers(snapshot?.rows ?? []),[snapshot])
  const {counts,matches:filtered} = useMemo(()=>filterSummaryContainers(full,filters),[full,filters])
  const matches = useMemo(()=>sortContainers(filtered,sort),[filtered,sort])
  const repositories = useMemo(()=>Array.from(full.repositories,([name,count])=>
    <option key={name} value={repoPrefix+name}>{count} · {name || '未知仓库'}</option>),[full])
  useEffect(()=>{
    list.current?.scrollTo(0,0)
    setDownloadFailed(false)
  },[filters,sort,snapshot])
  if (!props.visible) return null
  const summary = containerSummary(counts)
  const selected = healthOptionKey(state,health)
  function chooseHealth(key:string) {
    const pair = full.combinations.get(key)
    if (pair) setFilters({...filters,state:pair.state,health:pair.health})
    else {
      const option = healthOptions.find(value=>value===key)
      if (option) setFilters({...filters,state:null,health:option})
    }
  }
  function clearFilters() {
    setFilters(allSummaryFilters)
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
    <div className="metric-heading" style={{gap:4,paddingInline:6,height:32}}>
      <Icon name="box" size={17}/><h2>Docker 容器</h2><small>只读</small>
      <span className="grow"/>
      {snapshot && <button type="button" aria-label="导出 CSV" disabled={!matches.length} onClick={download}
        title={matches.length?'按列表顺序导出当前筛选结果为 CSV':'没有可导出的容器'} style={{paddingInline:2,gap:3}}>
        <Icon name="download" size={14}/>CSV
      </button>}
      <Button label="刷新容器状态" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert" tabIndex={0}
      style={{lineHeight:1.2,padding:'2px 4px',flexShrink:1,overflow:'auto'}}>
      查询失败，{error}{snapshot && '。仍显示上次结果。'}
    </div>}
    {!snapshot && busy && <div className="hint">正在读取容器列表…</div>}
    {snapshot && <>
      <div className="container-counts" role="group" aria-label="筛选容器状态"
        style={{lineHeight:1.15,padding:'2px 6px'}}>
        {groups.map(key=><button key={key} className={key} aria-pressed={group===key}
          title={'显示'+containerFilters[key]+'容器'} onClick={()=>setFilters({...filters,group:key})}>
          <b style={{lineHeight:1.1,fontSize:16}}>{summary[key].count}</b>{containerFilters[key]}<br/>
          <small>{summary[key].percent}%</small>
        </button>)}
      </div>
      <div className="service-filter snapshot-tools" style={{margin:'0 6px',gap:4}}>
        <label className="search" style={{paddingInline:4,gap:4,height:26}}>
          <Icon name="search" size={14}/>
          <input ref={input} type="search" aria-label="搜索容器名称、镜像或 ID" placeholder="名称/镜像/ID"
            autoComplete="off" spellCheck={false} maxLength={512} value={query}
            onChange={e=>setFilters({...filters,query:e.target.value})}/>
        </label>
        <select aria-label="筛选容器健康状态" title={state===null
          ? '健康档位或原始状态 × 健康，计数取完整快照。无健康检查表示未显示健康标记。'
          : pairLabel(state,health)+'，计数取完整快照'}
          style={{...selectStyle,maxWidth:'55%'}} value={selected} onChange={e=>chooseHealth(e.target.value)}>
          {healthOptions.map(key=><option key={key} value={key}>{containerHealthFilters[key]} {full.groups.all[key]}</option>)}
          <optgroup label="原始运行状态 × 健康">
            {Array.from(full.combinations,([key,pair])=>
              <option key={key} value={key}>{pairLabel(pair.state,pair.health)} · {pair.count}</option>)}
            {state!==null && !full.combinations.has(selected) &&
              <option value={selected}>{pairLabel(state,health)} · 0</option>}
          </optgroup>
        </select>
      </div>
      <div className="service-filter" style={{margin:'3px 6px 0',gap:4}}>
        <select aria-label="筛选镜像仓库" style={{...selectStyle,flex:1}}
          title={repository===null?'完整快照按仓库统计，去掉标签和摘要，保留仓库端口':repository || '未知仓库'}
          value={repository===null?'':repoPrefix+repository}
          onChange={e=>setFilters({...filters,repository:e.target.value ? e.target.value.slice(repoPrefix.length) : null})}>
          <option value="">全部仓库 · {full.repositories.size} 组</option>
          {repositories}
          {repository!==null && !full.repositories.has(repository) &&
            <option value={repoPrefix+repository}>0 · {repository || '未知仓库'}</option>}
        </select>
        <select aria-label="筛选端口映射" style={{...selectStyle,maxWidth:'46%'}}
          title="按完整快照计数。仅暴露容器端口不算主机端口映射。" value={mapping}
          onChange={e=>setFilters({...filters,mapping:e.target.value as ContainerSummaryFilters['mapping']})}>
          {mappingOptions.map(key=><option key={key} value={key}>{mappingLabels[key]} {full.mappings[key]}</option>)}
        </select>
      </div>
      <div className="container-summary container-order" style={{marginBlock:2,fontSize:11}}>
        <div style={{lineHeight:1.3}}>
          <span role="status">{downloadFailed ? `${matches.length} / ${counts.all}` : `显示 ${matches.length} / 共 ${counts.all} 个`}</span>
          {downloadFailed && <div role="alert" style={{color:'var(--error)'}}
            title="无法发起 CSV 下载，请检查浏览器下载设置。">CSV 下载失败</div>}
        </div>
        <div className="range" role="group" aria-label="容器排序" style={{lineHeight:1.35}}>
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
      <div className="container-list" role="region" aria-label="组合汇总与容器列表" ref={list} tabIndex={0}
        style={{minHeight:92}}>
        <CombinationTable summary={full} filters={filters} choose={setFilters}/>
        <ul aria-label="容器列表" style={{listStyle:'none',margin:0,padding:0}}>
          {!matches.length && <li className="hint">
            {counts.all?'没有匹配的容器':'暂无容器'}，无法导出 CSV
            {(query || group!=='all' || health!=='all' || state!==null || repository!==null || mapping!=='all') &&
              <button type="button" className="reset-filters"
                title="清除搜索、状态、健康、镜像仓库和端口映射筛选" onClick={clearFilters}>清除筛选</button>}
          </li>}
          {matches.map((row,index)=><li key={row.id || 'missing-'+index} className="container-row">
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
      </div>
      <SnapshotTime time={snapshot.time} busy={busy}/>
    </>}
  </section>
}
