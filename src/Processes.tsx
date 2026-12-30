import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { defaultSort, formatRss, nextSort, processColumns, processList, processState, type ProcessColumn } from './processList'

export function Processes(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_processes')
  const [query,search] = useState('')
  const [sort,order] = useState(defaultSort)
  const list = useRef<HTMLDivElement>(null)
  const matches = useMemo(()=>processList(snapshot?.rows ?? [],query,sort),[snapshot,query,sort])
  useEffect(()=>{ if (list.current) list.current.scrollTop = 0 },[query,sort,snapshot])
  if (!props.visible) return null
  const direction = (column:ProcessColumn)=>column!==sort.column ? undefined : sort.descending ? 'descending' : 'ascending'
  return <section className="processes" aria-label="远程进程状态" aria-busy={busy}>
    <div className="metric-heading">
      <Icon name="cpu" size={17}/><h2>进程快照</h2><small>只读</small>
      <span className="grow"/>
      <Button label="刷新进程状态" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    <p className="process-note">CPU% 为进程生命周期平均值，多核可超过 100%。</p>
    {error && <div className="warning" role="alert">查询失败，{error}{snapshot && '。仍显示上次结果。'}</div>}
    {!snapshot && busy && <div className="hint">正在读取进程列表…</div>}
    {snapshot && <>
      <label className="search">
        <Icon name="search"/>
        <input type="search" aria-label="搜索进程名、用户或 PID" placeholder="搜索进程名、用户或 PID"
          autoComplete="off" spellCheck={false} maxLength={256} value={query} onChange={e=>search(e.target.value)}/>
      </label>
      <div className="process-tools">
        <span role="status">显示 {matches.length} / 共 {snapshot.rows.length} 个进程</span>
        <div role="group" aria-label="进程排序">
          排序
          {(Object.keys(processColumns) as ProcessColumn[]).map(column=>{
            const active = sort.column===column
            const arrow = active ? (sort.descending?' ↓':' ↑') : ''
            return <button key={column} aria-pressed={active} data-sort={column}
              title={'按'+processColumns[column]+(nextSort(sort,column).descending?'降序':'升序')+'排列'}
              onClick={()=>order(nextSort(sort,column))}>{processColumns[column]}{arrow}</button>
          })}
        </div>
      </div>
      <div className="process-list" ref={list} role="region" aria-label="进程列表" tabIndex={0}>
        {!matches.length ? <div className="hint">{snapshot.rows.length?'没有匹配的进程':'暂无进程'}</div> :
          <table aria-label="进程快照">
            <thead><tr>
              <th aria-sort={direction('pid')}>PID</th><th>父 PID</th><th>用户</th>
              <th aria-sort={direction('cpu')}>CPU%</th><th aria-sort={direction('memory')}>内存%</th>
              <th title="常驻内存">RSS</th><th>状态</th><th title="[[天-]时:]分:秒">运行时长</th><th title="仅显示 comm">进程名</th>
            </tr></thead>
            <tbody>{matches.map(row=><tr key={row.pid}>
              <td>{row.pid}</td><td>{row.ppid}</td><td><bdi title={row.user}>{row.user}</bdi></td>
              <td className="process-cpu">{row.cpu.toFixed(1)}</td><td>{row.memory.toFixed(1)}</td>
              <td title={row.rssKib+' KiB'}>{formatRss(row.rssKib)}</td>
              <td>{row.stat} <span>{processState(row.stat)}</span></td><td>{row.elapsed}</td>
              <td><bdi title={row.name}>{row.name}</bdi></td>
            </tr>)}</tbody>
          </table>}
      </div>
      <SnapshotTime time={snapshot.time} busy={busy}/>
    </>}
  </section>
}
