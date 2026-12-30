import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { defaultSort, diskColumns, diskList, formatCapacity, highUsage, nextSort, type DiskColumn } from './diskList'

const columns = Object.keys(diskColumns) as DiskColumn[]
const capacities = [['总容量','totalKib'],['已用','usedKib'],['可用','availableKib']] as const

export function Disks(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_filesystems')
  const [query,search] = useState('')
  const [sort,order] = useState(defaultSort)
  const list = useRef<HTMLUListElement>(null)
  const {counts,matches} = useMemo(()=>diskList(snapshot?.rows ?? [],query,sort),[snapshot,query,sort])
  useEffect(()=>{ list.current?.scrollTo(0,0) },[query,sort,snapshot])
  if (!props.visible) return null
  return <section className="disks" aria-label="文件系统容量" aria-busy={busy}>
    <div className="metric-heading">
      <Icon name="disk" size={17}/><h2>文件系统容量</h2><small>只读</small>
      <span className="grow"/>
      <Button label="刷新磁盘容量" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert">查询失败，{error}{snapshot && '。仍显示上次结果。'}</div>}
    {!snapshot && busy && <div className="hint">正在读取文件系统容量…</div>}
    {snapshot && <>
      <div className="disk-counts">
        <div><b>{counts.all}</b>文件系统</div>
        <div><b className={counts.high?'high':''}>{counts.high}</b>使用率 ≥ {highUsage}%</div>
      </div>
      <label className="search">
        <Icon name="search"/>
        <input type="search" aria-label="搜索挂载点或来源" placeholder="搜索挂载点或来源"
          autoComplete="off" spellCheck={false} maxLength={4096} value={query} onChange={e=>search(e.target.value)}/>
      </label>
      <div className="disk-summary">
        <span role="status">显示 {matches.length} / {counts.all}</span>
        <div role="group" aria-label="磁盘排序">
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
        {!matches.length && <li className="hint">没有匹配的文件系统</li>}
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
