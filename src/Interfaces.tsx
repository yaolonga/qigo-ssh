import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { addressClasses, addressClassKeys } from './interfaceAddress'
import { interfaceCsv, interfaceFileName } from './interfaceExport'
import { interfaceAddressFilters, type InterfaceAddressFilter } from './interfaceFilter'
import {
  addressGroupKeys, addressGroups, allSummaryFilters, filterSummaryInterfaces,
  summarizeInterfaces, type InterfaceSummaryFilters,
} from './interfaceSummary'
import { interfaceColumns, nextInterfaceSort, sortInterfaces, type InterfaceColumn, type InterfaceSort } from './interfaceSort'

const columns = Object.keys(interfaceColumns) as InterfaceColumn[]
const addressFilters = Object.keys(interfaceAddressFilters) as InterfaceAddressFilter[]
const classSections = [
  {title:'两族合计',options:addressGroupKeys.map(key=>({key,label:addressGroups[key].label}))},
  {title:'分类明细',options:addressClassKeys.map(key=>({key,label:addressClasses[key]}))},
]
const countStyle = {display:'block',font:'600 15px/1.2 var(--mono)',color:'var(--bright)'}
const selectStyle = {minWidth:0,height:26,padding:0,fontSize:11}
const toggleStyle = {minHeight:24,padding:'1px 0',fontSize:11,whiteSpace:'normal' as const}

function SnapshotSummary({summary,filter}:{
  summary:ReturnType<typeof summarizeInterfaces>
  filter:InterfaceSummaryFilters['addressClass']
}) {
  const {counts,classes:{entries,interfaces}} = summary
  return <details className="inventory-summary" style={{fontVariantNumeric:'tabular-nums',overflowWrap:'anywhere'}}>
    <summary style={{padding:'3px 6px',gap:3,flexWrap:'wrap'}} title="按完整快照统计，同一接口可有多类地址">
      <Icon name="down" size={14}/>接口与地址汇总
      <span style={{marginLeft:'auto'}}>{filter==='all' || filter==='onlyLoopback'
        ? '仅回环 '+interfaces.onlyLoopback+' 个接口' : entries[filter]+' 条 · '+interfaces[filter]+' 个接口'}</span>
    </summary>
    <dl aria-label="完整快照各地址族接口数" style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',
      margin:'3px 8px',columnGap:12,color:'var(--label)'}}>
      {addressFilters.filter(key=>key!=='all').map(key=><div key={key} style={{display:'flex',justifyContent:'space-between'}}>
        <dt>{interfaceAddressFilters[key]}</dt><dd style={{margin:0}}>{counts[key]} 个</dd>
      </div>)}
    </dl>
    {classSections.map(({title,options})=><div key={title} style={{margin:'3px 8px',borderTop:'1px solid var(--line)'}}>
      <h4 style={{margin:'3px 0'}}>{title}</h4>
      <dl aria-label={title+'的地址条目和接口数'} style={{margin:0}}>
        {options.map(({key,label})=><div key={key} style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) auto 5.5em',
          color:key===filter?'var(--teal)':'var(--label)'}}>
          <dt>{label}</dt>
          <dd style={{margin:0}}>{entries[key]} 条</dd>
          <dd style={{margin:0,textAlign:'right'}}>{interfaces[key]} 个接口</dd>
        </div>)}
      </dl>
    </div>)}
    <p style={{margin:'3px 8px'}}>仅回环 {interfaces.onlyLoopback} 个接口。私有含 IPv6 ULA，公网含 IPv6 全局。按地址段分类，无法判断公网可达性。</p>
  </details>
}

export function Interfaces(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_interfaces')
  const [filters,setFilters] = useState(allSummaryFilters)
  const [sort,order] = useState<InterfaceSort>(null)
  const [downloadFailed,failDownload] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const {query,state,noMac,address,addressClass} = filters
  const activeFilters = query!=='' || state!=='all' || noMac || address!=='all' || addressClass!=='all'
  const summary = useMemo(()=>summarizeInterfaces(snapshot?.rows ?? []),[snapshot])
  const {totals,counts,classes} = summary
  const filtered = useMemo(()=>filterSummaryInterfaces(summary,filters),[summary,filters])
  const matches = useMemo(()=>sortInterfaces(filtered,sort),[filtered,sort])
  useEffect(()=>{
    list.current?.scrollTo(0,0)
    failDownload(false)
  },[filters,sort,snapshot])
  function change(patch:Partial<InterfaceSummaryFilters>) {
    setFilters(current=>({...current,...patch}))
  }
  function clearFilters(key?:keyof InterfaceSummaryFilters) {
    if (key) change({[key]:allSummaryFilters[key]})
    else setFilters(allSummaryFilters)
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
    } catch {
      failDownload(true)
      list.current?.scrollTo(0,0)
    }
  }
  if (!props.visible) return null
  return <section className="interfaces" aria-label="网络接口" aria-busy={busy}>
    <div className="metric-heading">
      <Icon name="globe" size={17}/><h2>网络接口</h2><small>只读</small>
      <span className="grow"/>
      <Button label="导出当前筛选结果为 CSV" icon="download" disabled={!matches.length} onClick={download}/>
      <Button label="刷新网络接口" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert" style={{lineHeight:1.2,paddingBlock:2,flexShrink:1,overflow:'auto'}}>
      查询失败，{error}{snapshot && '。仍显示上次结果。'}
    </div>}
    {!snapshot && busy && <div className="hint">正在读取网络接口…</div>}
    {snapshot && <>
      <div className="interface-counts" style={{gridTemplateColumns:'repeat(4,minmax(0,1fr))',lineHeight:1.2,fontSize:11,paddingBlock:3}}>
        <div><b style={countStyle}>{totals.all}</b>全部接口</div>
        <div title="按接口的 UP 标志计数，与链路状态分开"><b style={countStyle}>{totals.up}</b>已启用 UP</div>
        <div title="按完整快照中的地址条目计数"><span style={countStyle}>{totals.ipv4}</span>IPv4 地址</div>
        <div title="按完整快照中的地址条目计数"><span style={countStyle}>{totals.ipv6}</span>IPv6 地址</div>
      </div>
      <div className="process-tools snapshot-tools" style={{marginInline:6}}>
        <label className="search" style={{margin:0,height:26,paddingInline:5,gap:4}}>
          <Icon name="search"/>
          <input ref={input} type="search" aria-label="搜索接口名或地址" placeholder="搜索接口名、IP 或 MAC"
            autoComplete="off" spellCheck={false} maxLength={64} value={query}
            onChange={e=>change({query:e.target.value})}/>
        </label>
        <button type="button" aria-label="清除全部筛选" title="清除全部筛选，保留排序" style={{paddingBlock:3}}
          disabled={!activeFilters} onClick={()=>clearFilters()}>清除</button>
      </div>
      <div className="range" role="group" aria-label="按管理状态和 MAC 筛选，计数取完整快照"
        style={{margin:'3px 5px 0',padding:1,fontVariantNumeric:'tabular-nums'}}>
        {(['up','nonUp'] as const).map(key=><button type="button" key={key} aria-pressed={state===key}
          title="按管理状态筛选，与链路状态无关，再点取消" style={toggleStyle}
          onClick={()=>change({state:state===key?'all':key})}>{key==='up'?'仅 UP':'非 UP'} {counts[key]}</button>)}
        <button type="button" aria-pressed={noMac} title="仅显示没有 MAC 的接口，再点取消" style={toggleStyle}
          onClick={()=>change({noMac:!noMac})}>无 MAC {counts.noMac}</button>
      </div>
      <div className="service-filter" style={{margin:'3px 5px 0',gap:4}}>
        <select aria-label="筛选地址族" title="按接口地址字段筛选，计数取完整快照" style={{...selectStyle,flex:3}}
          value={address} onChange={e=>change({address:e.target.value as InterfaceAddressFilter})}>
          {addressFilters.map(key=><option key={key} value={key}>{interfaceAddressFilters[key]} {counts[key]}</option>)}
        </select>
        <select aria-label="筛选地址分类" title="按完整快照中的接口计数，保留匹配接口的所有地址"
          style={{...selectStyle,flex:4}} value={addressClass}
          onChange={e=>change({addressClass:e.target.value as InterfaceSummaryFilters['addressClass']})}>
          <option value="all">全部分类 {counts.all}</option>
          {classSections.map(({title,options})=><optgroup key={title} label={title}>
            {options.map(({key,label})=><option key={key} value={key}>{label} {classes.interfaces[key]}</option>)}
          </optgroup>)}
          <option value="onlyLoopback">仅回环 {classes.interfaces.onlyLoopback}</option>
        </select>
      </div>
      <div className="interface-list" ref={list} role="region" aria-label="接口汇总与网络接口" tabIndex={0}
        style={{minHeight:91}}>
        {downloadFailed && <div role="alert" className="warning">无法发起 CSV 下载，请检查浏览器下载设置。</div>}
        <div className="disk-summary interface-order" role="group" aria-label="网络接口排序" style={{margin:'3px 6px 0'}}>
          <button type="button" aria-pressed={!sort} title="恢复接口原始顺序" style={{padding:'2px 6px'}} onClick={()=>order(null)}>原序</button>
          {columns.map(column=>{
            const active = sort?.column===column
            const next = nextInterfaceSort(sort,column)
            const label = interfaceColumns[column]
            return <button type="button" key={column} data-sort={column} aria-pressed={active} style={{padding:'2px 6px'}}
              aria-label={label+(active ? (sort.descending?'降序':'升序') : '')}
              title={'按'+label+(next.descending?'降序':'升序')+'排列'+(column==='state'?'，升序时 UP 优先，未知状态始终排最后':'')}
              onClick={()=>order(next)}>{label}{active && (sort.descending?' ↓':' ↑')}</button>
          })}
        </div>
        <div className="interface-summary" style={{lineHeight:1.25}}>
          <span role="status">显示 {matches.length} / {counts.all}</span>
          <span>IP / MAC 仅存内存，请勿外发</span>
        </div>
        <SnapshotSummary summary={summary} filter={addressClass}/>
        <ul aria-label="网络接口列表" style={{listStyle:'none',margin:0,padding:0}}>
          {!matches.length && <li className="hint">
            {counts.all?'没有匹配的网络接口':'暂无网络接口'}，无法导出 CSV。
            {activeFilters && <>
              {query.trim() && <button type="button" onClick={()=>clearFilters('query')} style={{color:'var(--teal)'}}>清除关键词</button>}
              {state!=='all' && <button type="button" onClick={()=>clearFilters('state')} style={{color:'var(--teal)'}}>清除{state==='up'?'仅 UP':'非 UP'}</button>}
              {noMac && <button type="button" onClick={()=>clearFilters('noMac')} style={{color:'var(--teal)'}}>清除无 MAC</button>}
              {address!=='all' && <button type="button" onClick={()=>clearFilters('address')} style={{color:'var(--teal)'}}>清除地址族</button>}
              {addressClass!=='all' && <button type="button" onClick={()=>clearFilters('addressClass')} style={{color:'var(--teal)'}}>清除地址分类</button>}
            </>}
          </li>}
          {matches.map(row=>{
            const {counts,onlyLoopback} = classes.byRow.get(row)!
            return <li key={row.name} className="interface-row">
              <div>
                <strong><bdi>{row.name}</bdi></strong>
                <span className={row.up?'up':'down'}>{row.up?'已启用 UP':'已停用 DOWN'}</span>
              </div>
              <dl>
                <dt>链路</dt><dd>{row.operState}</dd>
                <dt>MAC</dt><dd>{row.mac ?? '—'}</dd>
                {row.ipv4.length>0 && <><dt>IPv4</dt><dd>{row.ipv4.map((ip,i)=><code key={i}>{ip || '无效地址'}</code>)}</dd></>}
                {row.ipv6.length>0 && <><dt>IPv6</dt><dd>{row.ipv6.map((ip,i)=><code key={i}>{ip || '无效地址'}</code>)}</dd></>}
                {!row.ipv4.length && !row.ipv6.length && <><dt>IP</dt><dd>无地址</dd></>}
              </dl>
              {(row.ipv4.length>0 || row.ipv6.length>0) && <p style={{marginTop:4,color:'var(--sub)',fontSize:11}}>
                {onlyLoopback && '仅回环 · '}
                {addressClassKeys.filter(key=>counts[key]).map(key=>addressClasses[key]+' '+counts[key]).join(' · ')}
              </p>}
            </li>
          })}
        </ul>
      </div>
      <SnapshotTime time={snapshot.time} busy={busy}/>
    </>}
  </section>
}
