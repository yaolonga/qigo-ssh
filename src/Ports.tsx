import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import {
  allPorts, filterPorts, portFilterCounts, protocolGroup, protocolLabels, scopeLabels,
  updatePortFilters, type PortFilters,
} from './portFilter'
import { portService, portsCsv, portsFilename } from './portRisk'
import { nextPortSort, portColumns, sortPorts, type PortColumn, type PortSort } from './portSort'

const protocols = Object.keys(protocolLabels) as PortFilters['protocol'][]
const scopes = Object.keys(scopeLabels) as PortFilters['scope'][]
const columns = Object.keys(portColumns) as PortColumn[]
const sortButton = {flex:'auto',padding:'1px 0',fontSize:'inherit'}

export function Ports(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_ports')
  const [filters,change] = useReducer(updatePortFilters,allPorts)
  const {query,protocol,scope} = filters
  const [sort,order] = useState<PortSort>(null)
  const [downloadFailed,failDownload] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const {protocols:counts,scopes:scopeCounts,exposure} = useMemo(()=>portFilterCounts(snapshot?.rows ?? []),[snapshot])
  const filtered = useMemo(()=>filterPorts(snapshot?.rows ?? [],filters),[snapshot,filters])
  const matches = useMemo(()=>sortPorts(filtered,sort),[filtered,sort])
  const activeFilters = protocol!=='all' || scope!=='all' || query!==''
  const showOther = counts.other>0 || protocol==='other'
  useEffect(()=>{
    list.current?.scrollTo(0,0)
    failDownload(false)
  },[protocol,scope,query,sort,snapshot])
  function clearFilters() {
    change(null)
    input.current?.focus()
  }
  function download() {
    if (!matches.length) return
    failDownload(false)
    try {
      const blob = new Blob(['\uFEFF',portsCsv(matches)],{type:'text/csv;charset=utf-8'})
      const link = document.createElement('a')
      const url = URL.createObjectURL(blob)
      try {
        link.download = portsFilename(new Date())
        link.href = url
        document.body.append(link)
        link.click()
      } finally {
        link.remove()
        window.setTimeout(()=>URL.revokeObjectURL(url),1000)
      }
    } catch { failDownload(true) }
  }
  if (!props.visible) return null
  return <section className="ports" aria-label="监听端口" aria-busy={busy}>
    <div className="metric-heading" style={{gap:4,paddingInline:8}}>
      <Icon name="globe" size={17}/><h2>监听端口</h2><small>只读</small>
      <span className="grow"/>
      {snapshot && <Button label="清除全部筛选" icon="clear" disabled={!activeFilters} onClick={clearFilters}/>}
      <Button label="导出当前筛选结果为 CSV" icon="download" disabled={!matches.length} onClick={download}/>
      <Button label="刷新监听端口" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert" style={{lineHeight:1.3}}>查询失败，{error}{snapshot && '。仍显示上次结果。'}</div>}
    {!snapshot && busy && <div className="hint">正在读取监听端口…</div>}
    {snapshot && <>
      <div className="port-counts" role="group" aria-label="筛选协议"
        style={{paddingBottom:0,paddingInline:6,gridAutoColumns:showOther?'auto':'1fr'}}>
        {protocols.map(key=>(key!=='other' || showOther) && <button type="button" key={key} className={key}
          aria-pressed={protocol===key} style={{display:'flex',flexWrap:'wrap',gap:showOther?2:4,paddingBlock:2}}
          title={'显示'+protocolLabels[key]+'协议的监听套接字，计数取完整快照'} onClick={()=>change({protocol:key})}>
          {protocolLabels[key]} <b style={{fontSize:showOther?12:15}}>{counts[key]}</b>
        </button>)}
      </div>
      <div className="port-summary" role="group" aria-label="完整快照的监听范围"
        title="按完整快照的绑定地址计数，接口限制仍适用。监听范围无法说明外部是否可达。"
        style={{lineHeight:1.3,fontVariantNumeric:'tabular-nums'}}>
        <span>全部地址　TCP {exposure.tcp.wildcard} · UDP {exposure.udp.wildcard}</span>
        <span>仅本机　　TCP {exposure.tcp.loopback} · UDP {exposure.udp.loopback}</span>
      </div>
      <div className="service-filter snapshot-tools" style={{gap:4,margin:'0 6px'}}>
        <label className="search" style={{paddingInline:5,gap:4}}>
          <Icon name="search" size={14}/>
          <input ref={input} type="search" aria-label="搜索端口、地址或进程名" placeholder="端口/地址/进程"
            autoComplete="off" spellCheck={false} maxLength={255} value={query} onChange={e=>change({query:e.target.value})}/>
        </label>
        <select aria-label="筛选绑定范围" title="按绑定范围筛选，计数取完整快照。全部地址不代表外部可达。"
          style={{paddingInline:2}} value={scope} onChange={e=>change({scope:e.target.value as PortFilters['scope']})}>
          {scopes.map(key=><option key={key} value={key}>{scopeLabels[key]} {scopeCounts[key]}</option>)}
        </select>
      </div>
      <div className="port-summary" style={{alignItems:'center',margin:'2px 6px',gap:2,fontSize:11}}>
        <span role="status">{downloadFailed ? `${matches.length}/${counts.all}` : `显示 ${matches.length} / 共 ${counts.all} 项`}</span>
        {downloadFailed && <span role="alert" title="无法发起 CSV 下载，请检查浏览器下载设置">导出失败</span>}
        <div className="range" role="group" aria-label="监听端口排序"
          style={{margin:0,padding:2,flex:1,minWidth:'max-content',maxWidth:160}}>
          <button type="button" style={sortButton} aria-pressed={sort===null} disabled={!matches.length}
            aria-label="默认排序，按协议、端口号和地址升序" title="恢复默认排序，按协议、端口号和地址升序"
            onClick={()=>order(null)}>默认</button>
          {columns.map(column=>{
            const active = sort?.column===column
            const next = nextPortSort(sort,column)
            const label = column==='scope' ? '绑定范围' : portColumns[column]
            return <button type="button" key={column} data-sort={column} style={sortButton}
              aria-pressed={active} disabled={!matches.length}
              aria-label={label+(active ? (sort.descending?'降序':'升序') : '')}
              title={'按'+label+(next.descending?'降序':'升序')+'排列'+
                (column==='scope'?'，升序时全部地址优先，降序时仅本机优先，其他始终排最后':'')}
              onClick={()=>order(next)}>{portColumns[column]}{active && (sort.descending?'↓':'↑')}</button>
          })}
        </div>
      </div>
      <ul className="port-list" aria-label="监听套接字" ref={list}>
        {!matches.length && <li className="hint">
          {counts.all?'没有匹配的监听端口':'暂无监听端口'}，无法导出 CSV。
          {activeFilters && <button type="button" onClick={clearFilters} style={{color:'var(--teal)'}}>清除筛选</button>}
        </li>}
        {matches.map((row,i)=>{
          const service = portService(row.port)
          const group = protocolGroup(row.protocol)
          return <li className="port-row" key={i}>
            <div className="endpoint" style={{flexWrap:'wrap'}}>
              <span className={group} title={group==='other'?row.protocol:undefined}>{protocolLabels[group]}</span>
              <strong title="本地端口">{row.port}</strong>
              {service && <small title="常见用途，仅按端口号标注">{service}</small>}
              <code title="本地地址">{row.address}</code>
            </div>
            {row.processes.length ? row.processes.map((p,j)=>
              <div className="port-owner" key={j}><bdi>{p.name}</bdi><span>PID {p.pid}</span></div>
            ) : <p>进程不可见（可能权限不足）</p>}
          </li>
        })}
      </ul>
      <SnapshotTime time={snapshot.time} busy={busy}/>
    </>}
  </section>
}
