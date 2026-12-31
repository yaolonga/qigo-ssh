import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { protocolGroup, protocolLabels, scopeLabels } from './portFilter'
import { portService, portsCsv, portsFilename } from './portRisk'
import { nextPortSort, portColumns, sortPorts, type PortColumn, type PortSort } from './portSort'
import {
  allPortSummaryFilters, bandLabels, bandRanges, bindingLabels, familyLabels,
  filterSummaryPorts, riskLabels, summarizePorts, type PortSummaryFilters,
} from './portSummary'

const protocols = Object.keys(protocolLabels) as PortSummaryFilters['protocol'][]
const familyKeys = Object.keys(familyLabels) as (keyof typeof familyLabels)[]
const bandKeys = Object.keys(bandLabels) as (keyof typeof bandLabels)[]
const bindingKeys = Object.keys(bindingLabels) as (keyof typeof bindingLabels)[]
const riskKeys = Object.keys(riskLabels) as (keyof typeof riskLabels)[]
const columns = Object.keys(portColumns) as PortColumn[]
const sortButton = {flex:'auto',padding:'1px 0',fontSize:'inherit'}
const rangeStyle = {margin:'1px 6px',padding:1,lineHeight:1.4,fontVariantNumeric:'tabular-nums'}

const conflictHint = '同协议、同端口有多个不同绑定，可能冲突。双栈或不同接口可正常共存，请按实际配置核对。'

function BindingSummary({summary,filters,change}:{
  summary:ReturnType<typeof summarizePorts>
  filters:PortSummaryFilters
  change:(patch:Partial<PortSummaryFilters>)=>void
}) {
  const {bindings,protocols,distinctPorts,risks,conflictGroups} = summary
  const {scope,risk,conflictsOnly} = filters
  return <div className="port-summary" role="group" aria-label="完整快照的监听范围"
    title="按套接字计数，端口号跨协议、绑定去重。接口限制仍适用，监听范围无法说明外部是否可达。"
    style={{display:'block',margin:'4px 6px',lineHeight:1.4,fontVariantNumeric:'tabular-nums',overflowWrap:'anywhere'}}>
    <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',flexWrap:'wrap',gap:2}}>
      <span>快照 {protocols.all} 条 · {distinctPorts} 个不同端口号</span>
      <div className="range" style={{margin:0,padding:2}}>
        <button type="button" aria-pressed={conflictsOnly} title={'筛选多绑定。'+conflictHint}
          aria-label={`同端口多绑定 ${conflictGroups} 组`} style={{...sortButton,paddingInline:4}}
          onClick={()=>change({conflictsOnly:!conflictsOnly})}>多绑定 {conflictGroups} 组</button>
      </div>
    </div>
    <div className="range" role="group" aria-label="筛选绑定风险"
      title="全部地址为高，指定地址为中，仅回环为低。地址无法识别时风险未知。无法据此判断外部可达性。"
      style={{margin:'3px 0',padding:2,alignItems:'center',flexWrap:'wrap'}}>
      <span style={{paddingInline:3}}>绑定风险</span>
      {riskKeys.map(key=>(key!=='unknown' || risks.unknown>0 || risk===key) &&
        <button type="button" key={key} aria-pressed={risk===key} style={{...sortButton,minWidth:'max-content'}}
          onClick={()=>change({risk:risk===key?'all':key})}>{riskLabels[key]} {risks[key]}</button>)}
    </div>
    <div className="range" style={{display:'grid',margin:'3px 0',padding:2,gap:1}}>
      {bindingKeys.map(key=>{
        const {all,tcp,udp} = bindings[key]
        if (key==='unknown' && !all && scope!==key) return null
        return <button type="button" key={key} aria-pressed={scope===key}
          style={{display:'grid',gridTemplateColumns:'1.4fr 1fr 1fr',gap:2,textAlign:'left',padding:'1px 4px',
            fontSize:'inherit',whiteSpace:'normal',overflowWrap:'anywhere'}}
          onClick={()=>change({scope:scope===key?'all':key})}>
          <span>{bindingLabels[key]} {all}</span><span>TCP {tcp}</span><span>UDP {udp}</span>
        </button>
      })}
    </div>
  </div>
}

export function Ports(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_ports')
  const [filters,setFilters] = useState(allPortSummaryFilters)
  const {query,protocol,scope,family,band,risk,conflictsOnly} = filters
  const [sort,order] = useState<PortSort>(null)
  const [downloadFailed,failDownload] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const summary = useMemo(()=>summarizePorts(snapshot?.rows ?? []),[snapshot])
  const {protocols:counts,families,bindings,bands} = summary
  const filtered = useMemo(()=>filterSummaryPorts(snapshot?.rows ?? [],filters,summary.conflicts),[snapshot,filters,summary])
  const matches = useMemo(()=>sortPorts(filtered,sort),[filtered,sort])
  const activeFilters = protocol!=='all' || scope!=='all' || query!=='' || family!=='all' || band!=='all' ||
    risk!=='all' || conflictsOnly
  const showOther = counts.other>0 || protocol==='other'
  useEffect(()=>{
    list.current?.scrollTo(0,0)
    failDownload(false)
  },[filters,sort,snapshot])
  function change(patch:Partial<PortSummaryFilters>) {
    setFilters(current=>({...current,...patch}))
  }
  function clearFilters() {
    setFilters(allPortSummaryFilters)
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
    <div className="metric-heading" style={{gap:4,paddingInline:8,height:34}}>
      <Icon name="globe" size={17}/><h2>监听端口</h2><small>只读</small>
      <span className="grow"/>
      {snapshot && <Button label="清除全部筛选" icon="clear" disabled={!activeFilters} onClick={clearFilters}/>}
      <Button label="导出当前筛选结果为 CSV" icon="download" disabled={!matches.length} onClick={download}/>
      <Button label="刷新监听端口" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert" style={{lineHeight:1.25,paddingBlock:2,flexShrink:1,maxHeight:49,overflow:'auto'}}>
      查询失败，{error}{snapshot && '。仍显示上次结果。'}
    </div>}
    {!snapshot && busy && <div className="hint">正在读取监听端口…</div>}
    {snapshot && <>
      <div className="port-counts" role="group" aria-label="筛选协议"
        style={{padding:'3px 6px 0',gridAutoColumns:showOther?'auto':'1fr'}}>
        {protocols.map(key=>(key!=='other' || showOther) && <button type="button" key={key} className={key}
          aria-pressed={protocol===key} style={{display:'flex',flexWrap:'wrap',gap:showOther?2:4,paddingBlock:1}}
          title={'显示'+protocolLabels[key]+'协议的监听套接字，计数取完整快照'} onClick={()=>change({protocol:key})}>
          {protocolLabels[key]} <b style={{fontSize:showOther?12:15}}>{counts[key]}</b>
        </button>)}
      </div>
      <div className="range" role="group" aria-label="筛选 IP 版本" style={rangeStyle}>
        {familyKeys.map(key=>{
          const {all,tcp,udp} = families[key]
          return <button type="button" key={key} aria-pressed={family===key} style={sortButton}
            title={`${key==='unknown'?'通配符 * 或无法识别的地址':familyLabels[key]}，完整快照 TCP ${tcp} · UDP ${udp}，再点取消`}
            onClick={()=>change({family:family===key?'all':key})}>{familyLabels[key]} {all}</button>
        })}
      </div>
      <div className="range" role="group" aria-label="筛选端口段" style={rangeStyle}>
        {bandKeys.map(key=>(key!=='invalid' || bands.invalid>0 || band===key) &&
          <button type="button" key={key} aria-pressed={band===key} style={sortButton}
            title={`${bandLabels[key]}端口（${bandRanges[key]}），计数取完整快照，再点取消`}
            onClick={()=>change({band:band===key?'all':key})}>{bandLabels[key]} {bands[key]}</button>)}
      </div>
      <div className="service-filter snapshot-tools" style={{gap:4,margin:'0 6px'}}>
        <label className="search" style={{paddingInline:5,gap:4}}>
          <Icon name="search" size={14}/>
          <input ref={input} type="search" aria-label="搜索端口、地址或进程名" placeholder="端口/地址/进程"
            autoComplete="off" spellCheck={false} maxLength={255} value={query} onChange={e=>change({query:e.target.value})}/>
        </label>
        <select aria-label="筛选绑定范围" title="其他包含指定地址和未知地址。全部地址不代表外部可达。"
          style={{paddingInline:2,maxWidth:'50%'}} value={scope} onChange={e=>change({scope:e.target.value as PortSummaryFilters['scope']})}>
          <option value="all">{scopeLabels.all} {counts.all}</option>
          {bindingKeys.map(key=>(key!=='unknown' || bindings.unknown.all>0 || scope===key) &&
            <option key={key} value={key}>{bindingLabels[key]} {bindings[key].all}</option>)}
          <option value="other">{scopeLabels.other} {bindings.specific.all+bindings.unknown.all}</option>
        </select>
      </div>
      <div className="port-summary" style={{alignItems:'center',margin:'2px 6px',gap:2,fontSize:11,flexWrap:'nowrap'}}>
        <div style={{lineHeight:1.25,textWrap:'balance'}}>
          <span role="status">{downloadFailed ? `${matches.length}/${counts.all}` : `显示 ${matches.length} / 共 ${counts.all} 项`}</span>
          {downloadFailed && <p role="alert" title="无法发起 CSV 下载，请检查浏览器下载设置">导出失败</p>}
        </div>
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
      <div className="port-list" role="region" aria-label="绑定汇总与监听列表" tabIndex={0} ref={list}
        style={{minHeight:91}}>
        {!matches.length && <div className="hint" style={{padding:6}}>
          {counts.all?'没有匹配的监听端口':'暂无监听端口'}，无法导出 CSV。
          {activeFilters && <button type="button" onClick={clearFilters} style={{color:'var(--teal)'}}>清除筛选</button>}
        </div>}
        <BindingSummary summary={summary} filters={filters} change={change}/>
        <ul aria-label="监听套接字" style={{listStyle:'none',margin:0,padding:0}}>
          {matches.map((row,i)=>{
            const service = portService(row.port)
            const group = protocolGroup(row.protocol)
            const bindingCount = summary.conflicts.get(row)
            return <li className="port-row" key={i}>
              <div className="endpoint" style={{flexWrap:'wrap'}}>
                <span className={group} title={group==='other'?row.protocol:undefined}>{protocolLabels[group]}</span>
                <strong title="本地端口">{row.port}</strong>
                {service && <small title="常见用途，仅按端口号标注">{service}</small>}
                <code title="本地地址">{row.address}</code>
              </div>
              {bindingCount && <p title={conflictHint} style={{color:'var(--amber)'}}>
                同端口 {bindingCount} 个绑定 · 可能冲突
              </p>}
              {row.processes.length ? row.processes.map((p,j)=>
                <div className="port-owner" key={j}><bdi>{p.name}</bdi><span>PID {p.pid}</span></div>
              ) : <p>进程不可见（可能权限不足）</p>}
            </li>
          })}
        </ul>
      </div>
      <SnapshotTime time={snapshot.time} busy={busy}/>
    </>}
  </section>
}
