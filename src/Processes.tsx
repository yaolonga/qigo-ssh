import { useEffect, useMemo, useRef, useState } from 'react'
import type { ProcessRow } from './api'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { defaultSort, formatRss, nextSort, processColumns, processList, processState, type ProcessColumn } from './processList'
import { processCsv, processFileName, processPercent, processSummary } from './processExport'

function downloadProcesses(matches:readonly ProcessRow[]) {
  const blob = new Blob(['\uFEFF',processCsv(matches)],{type:'text/csv;charset=utf-8'})
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  try {
    link.href = url
    link.download = processFileName(new Date())
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    window.setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
}

function ProcessLeaders({summary}:{summary:ReturnType<typeof processSummary>}) {
  // Scroll vertically with the rows, but stay in view when the table scrolls sideways.
  return <div role="group" aria-label={`当前 ${summary.count} 个进程占用汇总，CPU 为生命周期平均值`}
    style={{position:'sticky',left:0,display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))'}}>
    {(['cpu','memory'] as const).map(column=>
      <div className="process-note" key={column}>
        <strong style={{color:`var(--${column})`}}>{processColumns[column]} 前 {summary[column].length}</strong>
        {summary[column].map(({pid,name,value})=>
          <div key={pid} style={{display:'flex',flexWrap:'wrap',columnGap:4}}>
            <bdi style={{flex:'1 1 3em',maxWidth:'100%'}} title={name+' · PID '+pid}>{name}</bdi>
            <span style={{marginLeft:'auto'}}>{value}</span>
          </div>)}
      </div>)}
  </div>
}

export function Processes(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_processes')
  const [query,search] = useState('')
  const [sort,order] = useState(defaultSort)
  const [downloadFailed,setDownloadFailed] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const matches = useMemo(()=>processList(snapshot?.rows ?? [],query,sort),[snapshot,query,sort])
  const summary = useMemo(()=>processSummary(matches),[matches])
  useEffect(()=>{
    if (list.current) list.current.scrollTop = 0
    setDownloadFailed(false)
  },[query,sort,snapshot])
  if (!props.visible) return null
  function download() {
    if (!matches.length) return
    try {
      downloadProcesses(matches)
      setDownloadFailed(false)
    } catch { setDownloadFailed(true) }
  }
  const direction = (column:ProcessColumn)=>column!==sort.column ? undefined : sort.descending ? 'descending' : 'ascending'
  return <section className="processes" aria-label="远程进程状态" aria-busy={busy}>
    <div className="metric-heading">
      <Icon name="cpu" size={17}/><h2>进程快照</h2><small>只读</small>
      <span className="grow"/>
      <button type="button" aria-label="导出 CSV" disabled={!summary.count} onClick={download}
        title={summary.count?'导出当前筛选和排序的进程为 CSV':'没有可导出的进程'} style={{paddingInline:2,gap:3}}>
        <Icon name="download" size={14}/>CSV
      </button>
      <Button label="刷新进程状态" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    <p className="process-note">CPU% 为进程生命周期平均值，多核可超过 100%。</p>
    {error && <div className="warning" role="alert">查询失败，{error}{snapshot && '。仍显示上次结果。'}</div>}
    {downloadFailed && <div role="alert" className="warning">无法发起 CSV 下载，请检查浏览器下载设置。</div>}
    {!snapshot && busy && <div className="hint">正在读取进程列表…</div>}
    {snapshot && <>
      <label className="search">
        <Icon name="search"/>
        <input type="search" aria-label="搜索进程名、用户或 PID" placeholder="搜索进程名、用户或 PID"
          autoComplete="off" spellCheck={false} maxLength={256} value={query} onChange={e=>search(e.target.value)}/>
      </label>
      <div className="process-tools">
        <span role="status">显示 {summary.count} / 共 {snapshot.rows.length} 个进程</span>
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
        {!summary.count ? <div className="hint">{snapshot.rows.length?'没有匹配的进程':'暂无进程'}，无法导出 CSV</div> : <>
          <ProcessLeaders summary={summary}/>
          <table aria-label="进程快照">
            <thead><tr>
              <th aria-sort={direction('pid')}>PID</th><th>父 PID</th><th>用户</th>
              <th aria-sort={direction('cpu')}>CPU%</th><th aria-sort={direction('memory')}>内存%</th>
              <th title="常驻内存">RSS</th><th>状态</th><th title="[[天-]时:]分:秒">运行时长</th><th title="仅显示 comm">进程名</th>
            </tr></thead>
            <tbody>{matches.map(row=><tr key={row.pid}>
              <td>{row.pid}</td><td>{row.ppid}</td><td><bdi title={row.user}>{row.user}</bdi></td>
              <td className="process-cpu">{processPercent(row.cpu)}</td><td>{processPercent(row.memory)}</td>
              <td title={row.rssKib+' KiB'}>{formatRss(row.rssKib)}</td>
              <td>{row.stat} <span>{processState(row.stat)}</span></td><td>{row.elapsed}</td>
              <td><bdi title={row.name}>{row.name}</bdi></td>
            </tr>)}</tbody>
          </table>
        </>}
      </div>
      <SnapshotTime time={snapshot.time} busy={busy}/>
    </>}
  </section>
}
