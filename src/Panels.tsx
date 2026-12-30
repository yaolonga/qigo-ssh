import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { bytes, type Backend, type Listing, type Entry } from './api'
import { Button, Icon } from './Icon'
import { fileFilters, fileSelection, filterFiles, withFileKind, type FileFilter } from './fileFilter'
import { fileListCsv, fileListExportHint, fileListFileName, fileListSummary, fileModifiedDate } from './fileListSummary'
import { fileColumns, fileSize, nextFileSort, selectedPercent, sortFiles, withFileSize, type FileColumn, type FileSort } from './fileSort'

type Props = { api: Backend; sessionId: string }
const columns = Object.keys(fileColumns) as FileColumn[]
const filters = Object.keys(fileFilters) as FileFilter[]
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
  const [query,search] = useState('')
  const [filter,setFilter] = useState<FileFilter>('all')
  const searchInput = useRef<HTMLInputElement>(null)
  const table = useRef<HTMLDivElement>(null)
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
  // Filtering and sorting affect the table and CSV only. Downloads use the full listing in its original order.
  const {counts,matches} = useMemo(()=>filterFiles(dir?.files ?? [],query,filter),[dir,query,filter])
  const rows = useMemo(()=>sortFiles(matches,sort),[matches,sort])
  useEffect(()=>{
    if (table.current) table.current.scrollTop = 0
  },[query,filter,sort])
  function clearFilters() {
    search('')
    setFilter('all')
    searchInput.current?.focus()
  }
  function direction(column:FileColumn) {
    if (sort?.column===column) return sort.descending ? 'descending' : 'ascending'
  }
  const {files,chosen,hidden} = fileSelection(dir?.files ?? [],matches,selected)
  const downloadHint = '下载所选文件，共 '+chosen.length+' 个'+(hidden ? '，含筛选隐藏的 '+hidden+' 个' : '')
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
    <header style={{paddingInline:'clamp(4px, 2cqw, 17px)',gap:'clamp(3px, 1cqw, 9px)'}}>
      <Icon name="folderOpen" size={17} /><h2>文件浏览</h2><span className="tag">SFTP</span>
      <Button label="上级目录" icon="up" onClick={() => load(join('..'))} disabled={loading || path === '/'} />
      <form onSubmit={e => { e.preventDefault(); void load(input) }}>
        <input value={input} aria-label="远程路径" onChange={e => setInput(e.target.value)} spellCheck={false} style={{paddingInline:5}}/>
      </form>
      <input ref={searchInput} type="search" aria-label="搜索文件名" placeholder="文件名" autoComplete="off"
        spellCheck={false} value={query} onChange={e=>search(e.target.value)} style={{flex:1,maxWidth:180,paddingInline:4}}/>
      <div className="service-filter" style={{margin:0}}>
        <select aria-label="筛选文件类型" title="按类型筛选，数量来自当前目录全部已加载条目" value={filter}
          style={{height:27,padding:'0 2px',fontSize:12,maxWidth:110}} onChange={e=>setFilter(e.target.value as FileFilter)}>
          {filters.map(key=><option key={key} value={key}>{fileFilters[key]} {counts[key]}</option>)}
        </select>
      </div>
      <button className="file-upload" title="上传文件" aria-label="上传文件" disabled={picking || loading || !dir}
        onClick={()=>void enqueue()}><Icon name="upload"/><span>上传</span></button>
      <Button label="刷新目录" icon="refresh" disabled={loading} onClick={() => load(path)} />
    </header>
    {err && <div className="warning" role="alert">{err}{dir && '。仍显示上次读取的目录。'}</div>}
    <div className="tablewrap" ref={table}>
      <DirectorySummary dir={dir} selected={selected} loading={loading} notify={notify}
        rows={rows} sort={sort} onSort={setSort} onClear={filter!=='all' || query!=='' ? clearFilters : undefined}/>
      <table><thead><tr>
        <th aria-sort={direction('name')}><div className="file-choice" style={{gap:3,whiteSpace:'nowrap'}}>
          <input type="checkbox" aria-label="全选普通文件" title="全选或取消当前目录全部普通文件，含筛选隐藏项"
            checked={!!files.length && chosen.length===files.length} disabled={!files.length || loading}
            onChange={e=>select(new Set(e.target.checked?files.map(f=>f.name):[]))}/>名称
          {chosen.length>0 && <button className="batch-download" aria-label="下载所选文件" aria-description={downloadHint} title={downloadHint}
            style={{paddingInline:3,gap:2,fontSize:11}} disabled={picking || loading} onClick={()=>void enqueue(chosen)}>
            <Icon name="download" size={14}/>{chosen.length}
            {hidden>0 && <strong style={{color:'var(--amber)'}}>隐藏{hidden}</strong>}
          </button>}
        </div></th>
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

function DirectorySummary({dir,selected,loading,notify,rows,sort,onSort,onClear}:{
  dir?:Listing; selected:ReadonlySet<string>; loading:boolean; notify:(message:string)=>void
  rows:readonly Entry[]; sort:FileSort; onSort:(sort:FileSort)=>void; onClear?:()=>void
}) {
  const [expanded,toggle] = useState(false)
  const entries = dir?.files
  const summary = useMemo(()=>fileListSummary(entries?.map(f=>withFileSize(withFileKind(f))) ?? [],selected),[entries,selected])
  const {counts,largest,totalBytes,selectedCount,selectedBytes} = summary
  const exportHint = fileListExportHint(entries,loading) ?? (!rows.length ? '没有匹配的条目，无法导出' : null)
  const scope = (onClear ? '显示 '+rows.length+' / ' : '')+'共 '+summary.total+' 项'
    +(selectedCount ? '，已选 '+selectedCount : '')+(dir?.truncated ? '，目录已截断' : '')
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
  return <div className="directory" role="group" aria-label="目录汇总">
    <div className="directory-tools" style={{flexWrap:'nowrap',gap:2,paddingInline:'min(1.5cqw, 12px)'}}>
      <button className="directory-toggle" aria-expanded={expanded} onClick={()=>toggle(!expanded)}
        style={{flex:1,justifyContent:'flex-start',gap:2}} title={'查看目录汇总与导出说明，'+scope}>
        <Icon name={expanded?'down':'right'} size={14}/>
        <span style={{overflow:'hidden',textOverflow:'ellipsis',margin:0}}>
          {dir?.truncated && <strong className="truncated">已截断 · </strong>}目录汇总
          {selectedCount>0 && ' · 已选 '+selectedCount}
        </span>
        {dir && <span role="status" aria-label={scope} style={{flexShrink:0,font:'11px var(--mono)'}}>
          {onClear ? rows.length+'/' : '共 '}{summary.total}
          {dir.truncated && <strong className="truncated" title="目录已截断">+</strong>}
          {!onClear && ' 项'}
        </span>}
      </button>
      {dir && <div role="group" aria-label="文件排序" style={{flexWrap:'nowrap',gap:2}}>
        <span>排序</span>
        <button type="button" aria-pressed={!sort} disabled={!rows.length} title="恢复目录原始顺序" onClick={()=>onSort(null)}>原序</button>
        {columns.map(column=>{
          const active = sort?.column===column
          const next = nextFileSort(sort,column)
          return <button type="button" key={column} data-sort={column} aria-pressed={active} disabled={!rows.length}
            title={'按'+fileColumns[column]+(next.descending?'降序':'升序')+'排列，目录优先'}
            onClick={()=>onSort(next)}>{fileColumns[column]}{active && (sort.descending?' ↓':' ↑')}</button>
        })}
      </div>}
      <button className="csv" type="button" aria-label="导出清单 CSV" disabled={!!exportHint} onClick={exportCsv} style={{marginLeft:0}}
        title={exportHint ?? '按当前顺序导出全部匹配条目，不含文件内容'}>
        <Icon name="download" size={14}/><span>导出清单 CSV</span>
      </button>
    </div>
    {(expanded || exportHint) && <div className="disk-summary">
      <span role="status">{exportHint ?? '按表格顺序导出匹配条目，不含文件内容'}</span>
      {onClear && <button type="button" onClick={onClear}>清除筛选</button>}
      {expanded && dir && <>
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
            已勾选 {selectedCount} 个文件（{bytes(Number(selectedBytes))}），占{dir.truncated?'已加载':'当前目录'}文件总大小 {selectedPercent(summary)}%
          </> : '尚未勾选文件'}
        </span>
        {dir.truncated && <strong style={{color:'var(--amber)'}}>目录已截断，仅统计已加载条目，导出其中的匹配项</strong>}
      </>}
    </div>}
  </div>
}
