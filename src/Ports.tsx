import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { portFilters, portList, type PortFilter } from './portList'
import { portExposure, portService, portsCsv, portsFilename } from './portRisk'

const filters = Object.keys(portFilters) as PortFilter[]

export function Ports(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_ports')
  const [query,search] = useState('')
  const [filter,select] = useState<PortFilter>('all')
  const [downloadFailed,failDownload] = useState(false)
  const list = useRef<HTMLUListElement>(null)
  const {counts,matches} = useMemo(()=>portList(snapshot?.rows ?? [],query,filter),[snapshot,query,filter])
  const exposure = useMemo(()=>portExposure(snapshot?.rows ?? []),[snapshot])
  useEffect(()=>{
    list.current?.scrollTo(0,0)
    failDownload(false)
  },[filter,query,snapshot])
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
    <div className="metric-heading">
      <Icon name="globe" size={17}/><h2>监听端口</h2><small>只读</small>
      <span className="grow"/>
      <Button label="导出当前筛选结果为 CSV" icon="download" disabled={!matches.length} onClick={download}/>
      <Button label="刷新监听端口" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert" style={{lineHeight:1.3}}>查询失败，{error}{snapshot && '。仍显示上次结果。'}</div>}
    {!snapshot && busy && <div className="hint">正在读取监听端口…</div>}
    {snapshot && <>
      <div className="port-counts" role="group" aria-label="筛选协议" style={{paddingBottom:0}}>
        {filters.map(key=><button key={key} className={key} aria-pressed={filter===key}
          style={{display:'flex',flexWrap:'wrap',gap:4,paddingBlock:2}}
          title={'显示'+portFilters[key]+'监听套接字'} onClick={()=>select(key)}>
          {portFilters[key]} <b style={{fontSize:15}}>{counts[key]}</b>
        </button>)}
      </div>
      <div className="port-summary" role="group" aria-label="完整快照的监听范围"
        title="按完整快照的绑定地址计数，接口限制仍适用。监听范围无法说明外部是否可达。"
        style={{lineHeight:1.3,fontVariantNumeric:'tabular-nums'}}>
        <span>全部地址　TCP {exposure.tcp.wildcard} · UDP {exposure.udp.wildcard}</span>
        <span>仅本机　　TCP {exposure.tcp.loopback} · UDP {exposure.udp.loopback}</span>
      </div>
      <label className="search">
        <Icon name="search"/>
        <input type="search" aria-label="搜索端口、地址或进程名" placeholder="搜索端口、地址或进程名"
          autoComplete="off" spellCheck={false} maxLength={255} value={query} onChange={e=>search(e.target.value)}/>
      </label>
      <div className="port-summary">
        <span role="status">显示 {matches.length} / 共 {counts.all} 项</span>
        {downloadFailed
          ? <span role="alert" title="请检查浏览器下载设置">无法发起 CSV 下载</span>
          : <span>协议 · 端口升序</span>}
      </div>
      <ul className="port-list" aria-label="监听套接字" ref={list}>
        {!matches.length && <li className="hint">{counts.all?'没有匹配的监听端口':'暂无监听端口'}，无法导出 CSV。</li>}
        {matches.map((row,i)=>{
          const service = portService(row.port)
          return <li className="port-row" key={i}>
            <div className="endpoint" style={{flexWrap:'wrap'}}>
              <span className={row.protocol}>{portFilters[row.protocol]}</span>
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
