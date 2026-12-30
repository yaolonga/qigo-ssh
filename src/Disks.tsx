import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { defaultSort, diskColumns, diskList, formatCapacity, highUsage, nextSort, type DiskColumn } from './diskList'
import { diskCsv, diskFileName, diskTotals, formatDiskTotal } from './diskExport'

const columns = Object.keys(diskColumns) as DiskColumn[]
const capacities = [['总容量','totalKib'],['已用','usedKib'],['可用','availableKib']] as const
const countStyle = {display:'inline',fontSize:16}

export function Disks(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_filesystems')
  const [query,search] = useState('')
  const [sort,order] = useState(defaultSort)
  const [downloadFailed,failDownload] = useState(false)
  const list = useRef<HTMLUListElement>(null)
  const {counts,matches} = useMemo(()=>diskList(snapshot?.rows ?? [],query,sort),[snapshot,query,sort])
  const totals = useMemo(()=>diskTotals(snapshot?.rows ?? []),[snapshot])
  useEffect(()=>{
    list.current?.scrollTo(0,0)
    failDownload(false)
  },[query,sort,snapshot])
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
    <div className="metric-heading" style={{flexWrap:'wrap',height:'auto',minHeight:38,gap:4,paddingInline:8}}>
      <Icon name="disk" size={17}/><h2>文件系统容量</h2><small>只读</small>
      <button type="button" aria-label="导出 CSV" disabled={!matches.length} onClick={download}
        title={matches.length?'按当前排序导出筛选结果为 CSV':'没有可导出的文件系统'}
        style={{marginLeft:'auto',paddingInline:2,gap:3}}>
        <Icon name="download" size={13}/>CSV
      </button>
      <Button label="刷新磁盘容量" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert" style={{lineHeight:1.3}}>查询失败，{error}{snapshot && '。仍显示上次结果。'}</div>}
    {downloadFailed && <div className="warning" role="alert">无法发起 CSV 下载，请检查浏览器下载设置。</div>}
    {!snapshot && busy && <div className="hint">正在读取文件系统容量…</div>}
    {snapshot && <>
      <div className="disk-counts" role="group" aria-label="完整快照汇总"
        style={{gridAutoFlow:'row',gridTemplateColumns:'repeat(2,minmax(0,1fr))',rowGap:4,lineHeight:1.35}}>
        <div>文件系统 <b style={countStyle}>{counts.all}</b>
          <p title={totals.totalKib+' KiB'}>总容量 <strong>{formatDiskTotal(totals.totalKib)}</strong></p>
        </div>
        <div>使用率 ≥ {highUsage}% <b style={countStyle} className={counts.high?'high':''}>{counts.high}</b>
          <p title={totals.availableKib+' KiB'}>总可用 <strong>{formatDiskTotal(totals.availableKib)}</strong></p>
        </div>
        <p style={{gridColumn:'1 / -1'}}>按全部挂载点汇总，同一来源会重复计入</p>
      </div>
      <label className="search">
        <Icon name="search"/>
        <input type="search" aria-label="搜索挂载点或来源" placeholder="搜索挂载点或来源"
          autoComplete="off" spellCheck={false} maxLength={4096} value={query} onChange={e=>search(e.target.value)}/>
      </label>
      <div className="disk-summary">
        <span role="status">显示 {matches.length} / {counts.all}</span>
        <div role="group" aria-label="磁盘排序" style={{flexWrap:'wrap'}}>
          {columns.map(column=>{
            const active = column===sort.column
            const next = nextSort(sort,column)
            return <button key={column} data-sort={column} aria-pressed={active}
              title={'按'+diskColumns[column]+(next.descending?'降序':'升序')+'排列'}
              onClick={()=>order(next)}>{diskColumns[column]}{active && (sort.descending?' ↓':' ↑')}</button>
          })}
        </div>
      </div>
      <ul className="disk-list" ref={list} aria-label="文件系统列表" tabIndex={0}>
        {!matches.length && <li className="hint">{counts.all?'没有匹配的文件系统':'暂无文件系统'}，无法导出 CSV。</li>}
        {matches.map(row=><li key={row.mountPoint} className={'disk-row'+(row.usePercent>=highUsage?' high':'')}>
          <div className="disk-mount">
            <strong title="挂载点"><bdi>{row.mountPoint}</bdi></strong>
            <span title="使用率">{row.usePercent}%</span>
          </div>
          <code title="文件系统来源"><bdi>{row.source}</bdi></code>
          <div className="disk-track" role="meter" aria-label="使用率" aria-valuenow={row.usePercent}
            aria-valuemin={0} aria-valuemax={100} aria-valuetext={row.usePercent+'%'}>
            <div style={{width:row.usePercent+'%'}}/>
          </div>
          <dl>{capacities.map(([label,key])=><div key={key}>
            <dt>{label}</dt><dd title={row[key]+' KiB'}>{formatCapacity(row[key])}</dd>
          </div>)}</dl>
        </li>)}
      </ul>
      <SnapshotTime time={snapshot.time} busy={busy}/>
    </>}
  </section>
}
