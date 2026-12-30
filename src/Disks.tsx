import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { defaultSort, diskColumns, formatCapacity, highUsage } from './diskList'
import { diskFilters, diskUsage, filterDisks, type DiskFilter } from './diskFilter'
import { diskCsv, diskFileName, diskTotals, formatDiskTotal } from './diskExport'
import { nextDiskSort, sortDisks, type DiskColumn, type DiskSort } from './diskSort'

const labels = {...diskColumns,totalKib:'总容量',mountPoint:'挂载点'}
const columns:DiskColumn[] = ['usePercent','totalKib','availableKib','mountPoint']
const filters = Object.keys(diskFilters) as DiskFilter[]
const capacities = [['总容量','totalKib'],['已用','usedKib'],['可用','availableKib']] as const
const countStyle = {display:'inline',fontSize:15}

export function Disks(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_filesystems')
  const [query,search] = useState('')
  const [filter,select] = useState<DiskFilter>('all')
  const [sort,order] = useState<DiskSort>(defaultSort)
  const [downloadFailed,failDownload] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const {counts,matches:filtered} = useMemo(()=>filterDisks(snapshot?.rows ?? [],query,filter),[snapshot,query,filter])
  const matches = useMemo(()=>sortDisks(filtered,sort),[filtered,sort])
  const totals = useMemo(()=>diskTotals(snapshot?.rows ?? []),[snapshot])
  useEffect(()=>{
    list.current?.scrollTo(0,0)
    failDownload(false)
  },[query,filter,sort,snapshot])
  function clearFilters() {
    search('')
    select('all')
    input.current?.focus()
  }
  function download() {
    if (!matches.length) return
    failDownload(false)
    try {
      const blob = new Blob(['\uFEFF',diskCsv(matches)],{type:'text/csv;charset=utf-8'})
      const link = document.createElement('a')
      const url = URL.createObjectURL(blob)
      try {
        link.download = diskFileName(new Date())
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
  return <section className="disks" aria-label="文件系统容量" aria-busy={busy}>
    <div className="metric-heading" style={{flexWrap:'wrap',height:'auto',minHeight:34,gap:3,paddingInline:6}}>
      <Icon name="disk" size={17}/><h2>文件系统容量</h2><small>只读</small>
      <button type="button" aria-label="导出 CSV" disabled={!matches.length} onClick={download}
        title={matches.length?'按当前排序导出筛选结果为 CSV':'没有可导出的文件系统'}
        style={{marginLeft:'auto',paddingInline:2,gap:3}}>
        <Icon name="download" size={13}/>CSV
      </button>
      <Button label="刷新磁盘容量" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert" style={{lineHeight:1.3,paddingBlock:3}}>查询失败，{error}{snapshot && '。仍显示上次结果。'}</div>}
    {!snapshot && busy && <div className="hint">正在读取文件系统容量…</div>}
    {snapshot && <>
      <div className="disk-counts" role="group" aria-label="完整快照汇总"
        style={{gridAutoFlow:'row',gridTemplateColumns:'repeat(2,minmax(0,1fr))',rowGap:2,
          lineHeight:1.25,fontSize:11.5,paddingBlock:4}}>
        <div>文件系统 <b style={countStyle}>{counts.all}</b>
          <p title={totals.totalKib+' KiB'}>总容量 <strong>{formatDiskTotal(totals.totalKib)}</strong></p>
        </div>
        <div>使用率≥{highUsage}% <b style={countStyle} className={counts.high?'high':''}>{counts.high}</b>
          <p title={totals.availableKib+' KiB'}>总可用 <strong>{formatDiskTotal(totals.availableKib)}</strong></p>
        </div>
        <span role="status">显示 {matches.length} / {counts.all}</span>
        {downloadFailed ? <span role="alert" style={{color:'var(--error)'}}
          title="无法发起 CSV 下载，请检查浏览器下载设置">导出失败</span>
          : <span title="按全部挂载点汇总，同一来源会重复计入">同源挂载分别计入</span>}
      </div>
      <div className="service-filter snapshot-tools" style={{margin:'0 6px',gap:5}}>
        <label className="search" style={{paddingInline:4,gap:4}}>
          <Icon name="search" size={14}/>
          <input ref={input} type="search" aria-label="搜索挂载点或来源" placeholder="挂载点或来源"
            autoComplete="off" spellCheck={false} maxLength={4096} value={query} onChange={e=>search(e.target.value)}/>
        </label>
        <select aria-label="筛选文件系统使用率" title="按使用率筛选，数量来自完整快照" value={filter}
          style={{padding:'0 2px',alignSelf:'stretch',maxWidth:'52%',fontSize:11.5}}
          onChange={e=>select(e.target.value as DiskFilter)}>
          {filters.map(key=><option key={key} value={key}>{diskFilters[key]} {counts[key]}</option>)}
        </select>
      </div>
      <div className="disk-summary" role="group" aria-label="磁盘排序" style={{margin:'3px 8px'}}>
        {columns.map(column=>{
          const active = column===sort.column
          const next = nextDiskSort(sort,column)
          const label = labels[column]
          return <button type="button" key={column} data-sort={column} aria-pressed={active}
            style={{flex:'auto',paddingInline:4}} disabled={!matches.length}
            aria-label={label+(active ? (sort.descending?'降序':'升序') : '')}
            title={'按'+label+(next.descending?'降序':'升序')+'排列'}
            onClick={()=>order(next)}>{label}{active && (sort.descending?' ↓':' ↑')}</button>
        })}
      </div>
      <ul className="disk-list" ref={list} aria-label="文件系统列表" tabIndex={0}>
        {!matches.length && <li className="hint">
          {counts.all?'没有匹配的文件系统':'暂无文件系统'}，无法导出 CSV。
          {(query || filter!=='all') && <button type="button" className="reset-filters"
            title="清除搜索词和使用率筛选" onClick={clearFilters}>清除筛选</button>}
        </li>}
        {matches.map(row=>{
          const usage = diskUsage(row.usePercent)
          return <li key={row.mountPoint} className={'disk-row'+(usage==='high'?' high':'')}>
            <div className="disk-mount">
              <strong title="挂载点"><bdi>{row.mountPoint}</bdi></strong>
              <span title="使用率">{usage==='unknown'?'未知':row.usePercent+'%'}</span>
            </div>
            <code title="文件系统来源"><bdi>{row.source}</bdi></code>
            {usage!=='unknown' && <div className="disk-track" role="meter" aria-label="使用率" aria-valuenow={row.usePercent}
              aria-valuemin={0} aria-valuemax={100} aria-valuetext={row.usePercent+'%'}>
              <div style={{width:row.usePercent+'%'}}/>
            </div>}
            <dl>{capacities.map(([label,key])=><div key={key}>
              <dt>{label}</dt><dd title={row[key]+' KiB'}>{formatCapacity(row[key])}</dd>
            </div>)}</dl>
          </li>
        })}
      </ul>
      <SnapshotTime time={snapshot.time} busy={busy}/>
    </>}
  </section>
}
