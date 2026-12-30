import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { bytes, type Backend, type Listing, type Entry } from './api'
import { Button, Icon } from './Icon'
import { fileListCsv, fileListExportHint, fileListFileName, fileListSummary, fileModifiedDate } from './fileListSummary'
import { fileColumns, fileSize, nextFileSort, selectedPercent, sortFiles, withFileSize, type FileColumn, type FileSort } from './fileSort'

type Props = { api: Backend; sessionId: string }
const columns = Object.keys(fileColumns) as FileColumn[]
const time = new Intl.DateTimeFormat('sv-SE',{ year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', hour12:false })

export function Files({ api, sessionId, notify, queued, uploaded }: Props & {
  notify:(message:string) => void; queued:()=>void; uploaded?:string
}) {
  const [dir, setDir] = useState<Listing>()
  const [input,setInput] = useState('.')
  const [loading,setLoading] = useState(false)
  const [picking,pick] = useState(false)
  const [selected,select] = useState(new Set<string>())
  const [sort,setSort] = useState<FileSort>(null)
  const lastUpload = useRef(uploaded)
  const [err,setError] = useState('')
  const token = useRef(0)
  const load = useCallback(async (path:string, background=false) => {
    const request = ++token.current
    setLoading(true); setError('')
    try {
      const next = await api.invoke('list_files',{sessionId, path})
      if (request === token.current) {
        setDir(next)
        if (background) {
          select(old=>new Set(next.files.filter(f=>f.kind==='file' && old.has(f.name)).map(f=>f.name)))
        } else {
          setInput(next.path); select(new Set())
        }
      }
    } catch (e) {
      if (request === token.current) setError(String(e))
    } finally {
      if (request === token.current) setLoading(false)
    }
  },[api,sessionId])
  useEffect(() => { void load('.'); return () => { token.current++ } },[load])
  const path = dir?.path ?? '.'
  const join = (file:string) => path.replace(/\/$/,'') + '/' + file
  useEffect(()=>{
    if (loading || !dir || uploaded === lastUpload.current) return
    lastUpload.current = uploaded
    if (uploaded) void load(path,true)
  },[uploaded,path,dir,loading,load])
  // Only the table and its CSV follow the view order. Keep batch downloads in listing order.
  const rows = useMemo(()=>sortFiles(dir?.files ?? [],sort),[dir,sort])
  function direction(column:FileColumn) {
    if (sort?.column===column) return sort.descending ? 'descending' : 'ascending'
  }
  const files = dir?.files.filter(f=>f.kind==='file') ?? []
  const chosen = files.filter(f=>selected.has(f.name))
  async function enqueue(items?:Entry[]) {
    if (picking) return
    pick(true)
    try {
      const count = items
        ? await api.invoke('download',{sessionId,path,files:items.map(({name,size})=>({name,size}))})
        : await api.invoke('upload',{sessionId,path})
      if (count) { if (items) select(new Set()); queued() }
    } catch (e) { notify(String(e)) }
    finally { pick(false) }
  }
  return <section className="files">
    <header>
      <Icon name="folderOpen" size={17} /><h2>文件浏览</h2><span className="tag">SFTP</span>
      <Button label="上级目录" icon="up" onClick={() => load(join('..'))} disabled={loading || path === '/'} />
      <form onSubmit={e => { e.preventDefault(); void load(input) }}>
        <input value={input} aria-label="远程路径" onChange={e => setInput(e.target.value)} spellCheck={false} />
      </form>
      {chosen.length>0 && <button className="batch-download" aria-label="下载所选文件"
        disabled={picking || loading} onClick={()=>void enqueue(chosen)}><Icon name="download" size={14}/>{chosen.length}</button>}
      <Button label="上传文件" icon="upload" disabled={picking || loading || !dir} onClick={()=>void enqueue()} />
      <Button label="刷新目录" icon="refresh" disabled={loading} onClick={() => load(path)} />
    </header>
    {err && <div className="warning" role="alert">{err}{dir && '。仍显示上次读取的目录。'}</div>}
    <div className="tablewrap">
      <DirectorySummary dir={dir} selected={selected} loading={loading} notify={notify}
        rows={rows} sort={sort} onSort={setSort}/>
      <table><thead><tr><th aria-sort={direction('name')}><div className="file-choice"><input type="checkbox" aria-label="全选普通文件"
        checked={!!files.length && chosen.length===files.length} disabled={!files.length || loading}
        onChange={e=>select(new Set(e.target.checked?files.map(f=>f.name):[]))}/>名称</div></th>
        <th aria-sort={direction('size')}>大小</th>
        <th aria-sort={direction('modified')}>修改时间</th><th aria-label="操作"/></tr></thead>
        <tbody>{rows.map(file => <tr key={file.name}>
          <td><div className="file-choice">{file.kind==='file' ? <input type="checkbox"
            aria-label={'选择 '+file.name} checked={selected.has(file.name)} onChange={e=>{
              const next = new Set(selected)
              if (e.target.checked) next.add(file.name)
              else next.delete(file.name)
              select(next)
            }}/> : <i/>}<button className={'filename ' + file.kind} disabled={file.kind !== 'dir'} title={file.name}
            onClick={() => load(join(file.name))}>
            <Icon name={file.kind === 'dir' ? 'folder' : 'file'} /><span>{file.name}</span>
          </button></div></td>
          <td style={{overflowWrap:'anywhere'}}>{fileSize(file)===null ? '—' : bytes(file.size)}</td>
          <td>{modifiedAt(file.modified)}</td>
          <td>{file.kind === 'file' && <Button label={'下载 ' + file.name} icon="download" disabled={picking || loading} onClick={() => void enqueue([file])} />}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </section>
}

function modifiedAt(seconds: number | null) {
  const date = fileModifiedDate(seconds)
  return date ? time.format(date) : '—'
}

function DirectorySummary({dir,selected,loading,notify,rows,sort,onSort}:{
  dir?:Listing; selected:ReadonlySet<string>; loading:boolean; notify:(message:string)=>void
  rows:readonly Entry[]; sort:FileSort; onSort:(sort:FileSort)=>void
}) {
  const entries = dir?.files
  const summary = useMemo(()=>fileListSummary(entries?.map(withFileSize) ?? [],selected),[entries,selected])
  const {counts,largest,totalBytes,selectedCount,selectedBytes} = summary
  const exportHint = fileListExportHint(entries,loading)
  function exportCsv() {
    if (!entries || exportHint) return
    try {
      const blob = new Blob(['\uFEFF',fileListCsv(rows.map(withFileSize))],{type:'text/csv;charset=utf-8'})
      const link = document.createElement('a')
      const url = URL.createObjectURL(blob)
      try {
        link.download = fileListFileName(new Date())
        link.href = url
        document.body.append(link)
        link.click()
      } finally {
        link.remove()
        window.setTimeout(()=>URL.revokeObjectURL(url),1000)
      }
    } catch { notify('无法发起目录清单下载，请检查浏览器下载设置。') }
  }
  return <div className="disk-summary" role="group" aria-label="目录汇总"
    style={{justifyContent:'flex-start',columnGap:12,overflowWrap:'anywhere'}}>
    {dir && <>
      <span>共 <b>{summary.total}</b> 项</span>
      <span title={totalBytes.toLocaleString('zh-CN')+' 字节'}>普通文件 {counts.file} 个，合计 {bytes(Number(totalBytes))}（目录不计大小）</span>
      <span>目录 {counts.dir}</span>
      <span>其他 {counts.other}</span>
      {largest ? <span style={{display:'inline-flex',gap:4,alignItems:'baseline',maxWidth:'100%'}}>
        最大文件 <bdi title={largest.name}
          style={{maxWidth:'24ch',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{largest.name}</bdi>
        （{bytes(largest.size)}）
      </span> : <span>无普通文件</span>}
      <span aria-live="polite" title={selectedBytes.toLocaleString('zh-CN')+' 字节'}>
        {selectedCount ? <>
          已勾选 {selectedCount} 个文件（{bytes(Number(selectedBytes))}），占{dir.truncated?'已显示':'当前目录'}文件总大小 {selectedPercent(summary)}%
        </> : '尚未勾选文件'}
      </span>
      {dir.truncated && <strong style={{color:'var(--amber)'}}>目录已截断，仅统计和导出已显示条目</strong>}
      <div role="group" aria-label="文件排序" style={{flexWrap:'wrap',alignItems:'center',maxWidth:'100%'}}>
        排序
        <button type="button" aria-pressed={!sort} title="恢复目录原始顺序" onClick={()=>onSort(null)}>原序</button>
        {columns.map(column=>{
          const active = sort?.column===column
          const next = nextFileSort(sort,column)
          return <button type="button" key={column} data-sort={column} aria-pressed={active} disabled={!rows.length}
            title={'按'+fileColumns[column]+(next.descending?'降序':'升序')+'排列，目录优先'}
            onClick={()=>onSort(next)}>{fileColumns[column]}{active && (sort.descending?' ↓':' ↑')}</button>
        })}
      </div>
    </>}
    <button type="button" disabled={!!exportHint} onClick={exportCsv}
      title={exportHint ?? '按当前顺序导出全部已显示条目，不含文件内容'}>
      <Icon name="download" size={13}/>导出清单 CSV
    </button>
    <span role="status">{exportHint ?? '按表格顺序导出已显示条目，不含文件内容'}</span>
  </div>
}
