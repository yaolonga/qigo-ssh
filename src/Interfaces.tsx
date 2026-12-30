import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { interfaceList } from './interfaceList'
import { interfaceCsv, interfaceFileName, interfaceSummary } from './interfaceExport'
import { filterUpInterfaces, interfaceColumns, nextInterfaceSort, sortInterfaces, type InterfaceColumn, type InterfaceSort } from './interfaceSort'

const columns = Object.keys(interfaceColumns) as InterfaceColumn[]

export function Interfaces(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_interfaces')
  const [query,search] = useState('')
  const [onlyUp,setOnlyUp] = useState(false)
  const [sort,order] = useState<InterfaceSort>(null)
  const [downloadFailed,failDownload] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const {matches:searched} = useMemo(()=>interfaceList(snapshot?.rows ?? [],query),[snapshot,query])
  const matches = useMemo(()=>sortInterfaces(filterUpInterfaces(searched,onlyUp),sort),[searched,onlyUp,sort])
  const summary = useMemo(()=>interfaceSummary(snapshot?.rows ?? []),[snapshot])
  useEffect(()=>{
    list.current?.scrollTo(0,0)
    failDownload(false)
  },[query,onlyUp,sort,snapshot])
  function clearFilters() {
    search('')
    setOnlyUp(false)
    input.current?.focus()
  }
  function download() {
    if (!matches.length) return
    failDownload(false)
    try {
      const blob = new Blob(['\uFEFF',interfaceCsv(matches)],{type:'text/csv;charset=utf-8'})
      const link = document.createElement('a')
      const url = URL.createObjectURL(blob)
      try {
        link.href = url
        link.download = interfaceFileName(new Date())
        document.body.append(link)
        link.click()
      } finally {
        link.remove()
        window.setTimeout(()=>URL.revokeObjectURL(url),1000)
      }
    } catch { failDownload(true) }
  }
  if (!props.visible) return null
  return <section className="interfaces" aria-label="网络接口" aria-busy={busy}>
    <div className="metric-heading">
      <Icon name="globe" size={17}/><h2>网络接口</h2><small>只读</small>
      <span className="grow"/>
      <Button label="导出当前筛选结果为 CSV" icon="download" disabled={!matches.length} onClick={download}/>
      <Button label="刷新网络接口" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert">查询失败，{error}{snapshot && '。仍显示上次结果。'}</div>}
    {!snapshot && busy && <div className="hint">正在读取网络接口…</div>}
    {snapshot && <>
      <div className="interface-counts" style={{gridTemplateColumns:'repeat(4,minmax(0,1fr))',lineHeight:1.3}}>
        <div><b>{summary.all}</b>全部接口</div>
        <div title="按接口的 UP 标志计数，与链路状态分开"><b>{summary.up}</b>已启用 UP</div>
        <div title="按完整快照中的地址条目计数"><span style={{display:'block',font:'600 19px/1.35 var(--mono)',color:'var(--bright)'}}>{summary.ipv4}</span>IPv4 地址</div>
        <div title="按完整快照中的地址条目计数"><span style={{display:'block',font:'600 19px/1.35 var(--mono)',color:'var(--bright)'}}>{summary.ipv6}</span>IPv6 地址</div>
      </div>
      <div className="process-tools" style={{marginBlock:0}}>
        <label className="search" style={{margin:0,flex:1,minWidth:0}}>
          <Icon name="search"/>
          <input ref={input} type="search" aria-label="搜索接口名或地址" placeholder="搜索接口名、IP 或 MAC"
            autoComplete="off" spellCheck={false} maxLength={64} value={query} onChange={e=>search(e.target.value)}/>
        </label>
        <button type="button" aria-pressed={onlyUp} title="仅显示已启用的接口，按管理状态 UP 筛选"
          onClick={()=>setOnlyUp(value=>!value)}>仅 UP</button>
      </div>
      <div className="disk-summary" role="group" aria-label="网络接口排序" style={{marginBottom:0}}>
        <button type="button" aria-pressed={!sort} title="恢复接口原始顺序" onClick={()=>order(null)}>原序</button>
        {columns.map(column=>{
          const active = sort?.column===column
          const next = nextInterfaceSort(sort,column)
          const label = interfaceColumns[column]
          return <button type="button" key={column} data-sort={column} aria-pressed={active} style={{paddingInline:6}}
            aria-label={label+(active ? (sort.descending?'降序':'升序') : '')}
            title={'按'+label+(next.descending?'降序':'升序')+'排列'+(column==='state'?'，升序时 UP 优先，未知状态始终排最后':'')}
            onClick={()=>order(next)}>{label}{active && (sort.descending?' ↓':' ↑')}</button>
        })}
      </div>
      <div className="interface-summary">
        <span role="status">显示 {matches.length} / {summary.all}</span>
        <span>IP / MAC 仅存内存，请勿外发</span>
        {downloadFailed
          ? <span role="alert">无法发起 CSV 下载，请检查浏览器下载设置。</span>
          : null}
      </div>
      <ul className="interface-list" ref={list} aria-label="网络接口列表" tabIndex={0}>
        {!matches.length && <li className="hint">
          {summary.all?'没有匹配的网络接口':'暂无网络接口'}，无法导出 CSV。
          {(query || onlyUp) && <button type="button" onClick={clearFilters} style={{color:'var(--teal)'}}>清除筛选</button>}
        </li>}
        {matches.map(row=><li key={row.name} className="interface-row">
          <div>
            <strong><bdi>{row.name}</bdi></strong>
            <span className={row.up?'up':'down'}>{row.up?'已启用 UP':'已停用 DOWN'}</span>
          </div>
          <dl>
            <dt>链路</dt><dd>{row.operState}</dd>
            <dt>MAC</dt><dd>{row.mac ?? '—'}</dd>
            {row.ipv4.length>0 && <><dt>IPv4</dt><dd>{row.ipv4.map((ip,i)=><code key={i}>{ip}</code>)}</dd></>}
            {row.ipv6.length>0 && <><dt>IPv6</dt><dd>{row.ipv6.map((ip,i)=><code key={i}>{ip}</code>)}</dd></>}
            {!row.ipv4.length && !row.ipv6.length && <><dt>IP</dt><dd>无地址</dd></>}
          </dl>
        </li>)}
      </ul>
      <SnapshotTime time={snapshot.time} busy={busy}/>
    </>}
  </section>
}
