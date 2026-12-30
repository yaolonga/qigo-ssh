import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Backend, Snippet, SnippetDraft } from './api'
import { Modal } from './Dialogs'
import { Button, Icon } from './Icon'
import {
  readSnippetFile, saveSnippetImport, serializeSnippets, snippetError,
  snippetLimit, type SnippetPreview,
} from './snippet'
import {
  favoritesFirst, parseSnippetFavorites, pruneSnippetFavorites, serializeSnippetFavorites, toggleSnippetFavorite,
} from './snippetFavorites'
import { filterSnippets, snippetFilters, type SnippetFilter } from './snippetFilter'
import { nextSnippetSort, snippetColumns, sortSnippets, type SnippetColumn, type SnippetSort } from './snippetSort'
import { snippetCatalogCsv, snippetCatalogFileName, snippetSummary } from './snippetStats'
import { utf8Length } from './commandText'

type Text = Omit<SnippetDraft,'id'>
const disconnected = '当前没有活动终端，请先连接服务器。'
type Action = { kind:'edit'; draft:SnippetDraft } | { kind:'delete'; row:Snippet }
  | { kind:'import'; preview:SnippetPreview }

const pageSize = 50
const favoritesKey = 'harbor-ssh.snippet-favorites.v1'
const columns = Object.keys(snippetColumns) as SnippetColumn[]

function useSnippetFavorites(rows:readonly Snippet[]|undefined) {
  const [{ids,available},setFavorites] = useState(()=>{
    try {
      return {ids:parseSnippetFavorites(window.localStorage.getItem(favoritesKey)),available:true}
    } catch {
      return {ids:new Set<string>(),available:false}
    }
  })
  const favorites = useMemo(()=>rows ? pruneSnippetFavorites(ids,rows) : ids,[ids,rows])
  const save = useCallback((next:Set<string>)=>{
    // If reading failed, don't overwrite an unknown set with the temporary one.
    let stored = available
    if (stored) {
      try { window.localStorage.setItem(favoritesKey,serializeSnippetFavorites(next)) }
      catch { stored = false }
    }
    setFavorites({ids:next,available:stored})
  },[available])
  useEffect(()=>{
    if (favorites.size!==ids.size) save(favorites)
  },[favorites,ids,save])
  return {favorites,storageAvailable:available,toggleFavorite:(id:string)=>save(toggleSnippetFavorite(favorites,id))}
}

function SnippetImport({ api, preview, done, close }: {
  api:Backend; preview:SnippetPreview; done:(saved:Snippet[])=>void; close:()=>void
}) {
  const [page,setPage] = useState(0)
  const [progress,setProgress] = useState<number>()
  const [batch,setBatch] = useState<AbortController>()
  const [result,setResult] = useState<Awaited<ReturnType<typeof saveSnippetImport>>>()
  const {rows,ready,skipped,invalid} = preview
  const start = page*pageSize
  const pages = Math.ceil(rows.length/pageSize)

  async function confirm() {
    if (!ready || progress!==undefined) return
    const controller = new AbortController()
    setBatch(controller)
    setProgress(0)
    const outcome = await saveSnippetImport(preview,snippet=>api.invoke('save_snippet',{snippet}),
      setProgress,controller.signal)
    done(outcome.saved)
    setPage(0)
    setResult(outcome)
  }

  if (progress!==undefined && !result) {
    function stop() {
      batch?.abort()
      setBatch(undefined)
    }
    return <Modal title="正在导入片段" close={stop}>
      <div className="transfer-meter">
        正在保存 {progress} / {ready}
        <progress aria-label="导入进度" max={ready} value={progress}/>
      </div>
      <p>停止后会等当前一条保存完毕，已保存的片段会保留。</p>
      <footer><button disabled={!batch} onClick={stop}>{batch?'停止后续保存':'正在停止…'}</button></footer>
    </Modal>
  }
  return <Modal className="snippet-library" title={result?'片段导入结果':'导入片段预览'} close={close}>
    <div className="ssh-import-intro">
      {api.preview && <span className="demo">仅本页内存</span>}
      同名跳过（忽略首尾空白，区分大小写），保留已有片段和文件内首条有效记录。
      {!result && '请核对来源和命令。确认后逐条保存，不会填入终端。'}
    </div>
    <div role="status" className="ssh-import-intro">
      {result ? <>已导入 {result.saved.length} 条，保存失败 {result.failed.size} 条</> :
        <>将导入 {ready} 条</>}，跳过 {skipped} 条，无效 {invalid} 条
      {result?.stoppedAt!==undefined && <>，未处理 {ready-result.saved.length-result.failed.size} 条</>}
    </div>
    <div className="snippet-results" key={page}>
      {!rows.length && <div className="hint">文件中没有片段</div>}
      {rows.slice(start,start+pageSize).map((row,i)=>{
        const index = start+i
        const pending = result?.stoppedAt!==undefined && index>=result.stoppedAt
        const status = result?.failed.has(index) ? <span className="broadcast-failure">保存失败</span> :
          pending?'未处理':result?'已导入':'待导入'
        return <div className="snippet-row" key={index}>
          <div className="snippet-fill">
            <small>第 {index+1} 条 · </small>
            {row.kind==='invalid' && <span className="broadcast-failure">无效 · {row.reason}</span>}
            {row.kind==='skipped' && <span className="ssh-warn">同名跳过 · <bdi>{row.name}</bdi></span>}
            {row.kind==='ready' && <>
              {status} · <strong><bdi>{row.snippet.name}</bdi></strong>
              <code className="snippet-command">{row.snippet.command}</code>
              {row.snippet.description && <small>{row.snippet.description}</small>}
            </>}
          </div>
        </div>
      })}
    </div>
    {pages>1 && <div className="process-tools">
      <button disabled={!page} onClick={()=>setPage(page-1)}>上一页</button>
      {page+1} / {pages}
      <button disabled={page+1===pages} onClick={()=>setPage(page+1)}>下一页</button>
    </div>}
    <footer>
      <button autoFocus onClick={close}>{result?'返回片段库':'取消'}</button>
      {!result && <button className="primary" disabled={!ready} onClick={()=>void confirm()}>确认导入</button>}
    </footer>
  </Modal>
}

export function SnippetLibrary({ api, target, fill, close }: {
  api:Backend; target?:string; fill:(command:string,name:string)=>boolean; close:()=>void
}) {
  const [rows,setRows] = useState<Snippet[]>()
  const summary = useMemo(()=>rows && snippetSummary(rows),[rows])
  const {favorites,storageAvailable,toggleFavorite} = useSnippetFavorites(rows)
  const [preferFavorites,setPreferFavorites] = useState(false)
  const [loadError,setLoadError] = useState('')
  const [query,search] = useState('')
  const [filter,setFilter] = useState<SnippetFilter>('all')
  const [sort,setSort] = useState<SnippetSort>(null)
  const [action,setAction] = useState<Action>()
  const [busy,setBusy] = useState(false)
  const [error,warn] = useState('')
  const searchBox = useRef<HTMLInputElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const {matches,builtins,active:filtering} = useMemo(()=>filterSnippets(rows,query,filter),[rows,query,filter])
  const sorted = useMemo(()=>matches && sortSnippets(matches,sort),[matches,sort])

  useLayoutEffect(()=>{ results.current?.scrollTo(0,0) },[query,filter,sort])
  useEffect(()=>{
    api.invoke('list_snippets',undefined)
      .then(list=>setRows(list.sort((a,b)=>b.updatedAt-a.updatedAt)))
      .catch(e=>setLoadError(String(e)))
  },[api])
  useEffect(()=>{
    if (!action) searchBox.current?.focus()
  },[action])

  function clearFilters() {
    search('')
    setFilter('all')
    searchBox.current?.focus()
  }

  function change(next?:Action) {
    if (busy) return
    warn(''); setAction(next)
  }
  const back = () => change()
  const edit = ({id,name,command,description}:SnippetDraft) =>
    change({kind:'edit',draft:{id,name,command,description}})

  async function previewFile(file:File) {
    if (!rows || busy) return
    warn(''); setBusy(true)
    try { setAction({kind:'import',preview:await readSnippetFile(file,rows)}) }
    catch (e) { warn(e instanceof Error ? e.message : '无法读取片段文件') }
    finally { setBusy(false) }
  }
  function exportAll(format:'json'|'csv') {
    if (!rows?.length) return
    warn('')
    try {
      const file = format==='csv'
        ? new Blob(['\uFEFF',snippetCatalogCsv(rows)],{type:'text/csv;charset=utf-8'})
        : new Blob([serializeSnippets(rows)],{type:'application/json;charset=utf-8'})
      const link = document.createElement('a')
      link.download = format==='csv' ? snippetCatalogFileName(new Date()) : 'harbor-snippets-v1.json'
      link.href = URL.createObjectURL(file)
      try { link.click() }
      finally { setTimeout(()=>URL.revokeObjectURL(link.href),30_000) }
    } catch { warn('无法导出片段，请检查当前窗口是否支持下载。') }
  }

  async function commit() {
    if (!action || action.kind==='import' || busy) return
    warn(''); setBusy(true)
    try {
      if (action.kind === 'edit') {
        const issue = snippetError(action.draft)
        if (issue) { warn(issue); return }
        const saved = await api.invoke('save_snippet',{snippet:action.draft})
        setRows(list=>[saved,...(list ?? []).filter(s=>s.id!==saved.id)])
        clearFilters()
      } else {
        const { id } = action.row
        await api.invoke('delete_snippet',{id})
        setRows(list=>list?.filter(s=>s.id!==id))
      }
      setAction(undefined)
    } catch (e) { warn(String(e)) }
    finally { setBusy(false) }
  }

  if (action?.kind === 'import') {
    return <SnippetImport api={api} preview={action.preview} close={back} done={saved=>{
      if (saved.length) {
        setRows(list=>[...saved].reverse().concat(list ?? []))
        clearFilters()
      }
    }}/>
  }
  if (action?.kind === 'edit') {
    const { draft } = action
    const patch = (fields:Partial<Text>) => setAction({kind:'edit',draft:{...draft,...fields}})
    return <Modal title={draft.id ? '编辑片段' : '新建片段'} close={back} className="snippet-editor">
      <form autoComplete="off" onSubmit={e=>{e.preventDefault(); void commit()}}>
        <label>片段名称<input autoFocus value={draft.name} placeholder="例如 查看磁盘空间"
          onChange={e=>patch({name:e.target.value})}/></label>
        <label><span className="byte-count">{utf8Length(draft.command)} / 4096 字节</span>命令
          <textarea rows={4} value={draft.command} spellCheck={false} placeholder="请输入单行命令，例如 df -h"
            onChange={e=>patch({command:e.target.value})}/>
        </label>
        <label>说明（可选）<input value={draft.description} placeholder="记录用途或适用场景"
          onChange={e=>patch({description:e.target.value})}/></label>
        <p>{api.preview ? '演示片段仅存于内存，刷新后清空。' : '片段以明文保存在本机。'}请勿填写密码、密钥等敏感信息。</p>
        {error && <div role="alert" className="warning">{error}</div>}
        <footer><button type="button" disabled={busy} onClick={back}>取消</button>
          <button className="primary" disabled={busy}>保存片段</button></footer>
      </form>
    </Modal>
  }
  if (action?.kind === 'delete') {
    return <Modal title="删除片段" close={back}>
      <p>确定删除「{action.row.name}」？此操作无法撤销。</p>
      <code className="snippet-command">{action.row.command}</code>
      {error && <div role="alert" className="warning">{error}</div>}
      <footer><button disabled={busy} onClick={back}>取消</button>
        <button className="remove" disabled={busy} onClick={()=>void commit()}>确认删除</button></footer>
    </Modal>
  }
  if (busy) return <Modal title="导入片段" close={close}><p role="status">正在读取片段文件…</p></Modal>

  function insert(row:Text) {
    const issue = snippetError(row)
    if (issue) { warn(issue); return }
    if (!target || !fill(row.command,row.name)) warn(disconnected)
  }
  // Stable grouping keeps the selected order within each group. Exports still use rows.
  const mine = preferFavorites && sorted ? favoritesFirst(sorted,favorites) : sorted

  return <Modal title="命令片段库" close={close} className="snippet-library">
    <div className="snippet-tools" style={{flexWrap:'wrap',gap:6}}>
      <div className="search" style={{flexBasis:160,paddingInline:6}}><Icon name="search"/>
        <input type="search" aria-label="搜索片段" ref={searchBox} value={query}
          placeholder="搜索名称、命令或说明" onChange={e=>search(e.target.value)}/>
      </div>
      {summary && <select aria-label="按说明筛选个人片段" title="按说明筛选个人片段，数量来自完整个人库。内置示例只按关键词搜索。"
        style={{margin:0,width:'auto',height:36,padding:'0 4px',fontSize:12}}
        value={filter} disabled={!summary.total} onChange={e=>setFilter(e.target.value as SnippetFilter)}>
        {snippetFilters.map(({value,label,count})=>
          <option key={value} value={value}>{label} {summary[count]}</option>)}
      </select>}
      <div className="process-tools" role="group" aria-label="个人片段排序" style={{margin:0,fontSize:12}}>
        <button type="button" aria-pressed={!sort} disabled={!mine?.length}
          title="恢复个人片段原序，保留筛选和收藏优先设置" onClick={()=>setSort(null)}>原序</button>
        {columns.map(column=>{
          const {label,hint} = snippetColumns[column]
          const active = sort?.column===column
          const next = nextSnippetSort(sort,column)
          return <button type="button" key={column} data-sort={column} aria-pressed={active} disabled={!mine?.length}
            aria-label={label+(active ? (sort.descending?'，当前降序':'，当前升序') : '')}
            title={(preferFavorites?'收藏在前，组内':'')+'按'+label+(next.descending?'降序':'升序')+'排列。'+hint}
            onClick={()=>setSort(next)}>{label}{active && (sort.descending?' ↓':' ↑')}</button>
        })}
      </div>
      <button className="primary" disabled={!rows} onClick={()=>edit({id:'',name:'',command:'',description:''})}>
        <Icon name="plus"/>新建片段
      </button>
    </div>
    <div className="snippet-target" role="status">
      {error || !target ? <span className="unavailable">{error || disconnected}</span> :
        <><Icon name="term"/><strong title={target}>{target}</strong><span>点击填入，核对后自行回车</span></>}
    </div>
    {summary && <div className="container-summary" role="group" aria-label="全部个人片段汇总"
      style={{margin:'0 0 12px'}}>
      <span>个人片段共 {summary.total} 条</span>
      <span>有说明 {summary.withDescription}</span>
      <span>无说明 {summary.withoutDescription}</span>
      <span title="忽略名称首尾空白，区分大小写">重名 {summary.duplicateGroups} 组</span>
      <span>命令共 {summary.totalCharacters} 字符</span>
      <span>最长命令 {summary.longestCommand} 字符</span>
    </div>}
    <div className="snippet-results" ref={results}>
      <h3 style={{flexWrap:'wrap'}}>我的片段 {mine && <span className="count" role="status">{filtering && '匹配 '}{mine.length}</span>}
        {rows && <>
          <span className="count">收藏共 {favorites.size} 条</span>
          <span className="process-tools" style={{margin:0}}>
            <button type="button" aria-pressed={preferFavorites} title="收藏排在前面，两组各自按当前顺序排列"
              onClick={()=>setPreferFavorites(value=>!value)}>
              收藏优先
            </button>
          </span>
        </>}
        {api.preview && <small>仅存于内存，刷新后清空</small>}</h3>
      {rows && !storageAvailable && <div role="status" className="warning">
        本地存储不可用，收藏更改仅在本次打开片段库时有效。
      </div>}
      {loadError && <div role="alert" className="warning">{loadError}</div>}
      {!rows && !loadError && <div className="hint">正在读取片段…</div>}
      {mine?.length===0 && <div className="hint">
        {rows?.length ? '没有匹配的个人片段，仍可导出完整个人片段库。'
          : '个人片段库为空，无法导出。可以新建或导入片段。'}
        {filtering && <button type="button" className="reset-filters" title="清除搜索词和说明筛选"
          onClick={clearFilters}>清除筛选</button>}
      </div>}
      {mine?.map(row=>{
        const starred = favorites.has(row.id)
        return <div className="snippet-row" key={row.id}>
          <button className="snippet-fill" title="填入当前终端" onClick={()=>insert(row)}>
            <strong>{row.name}</strong>
            <code className="snippet-command">{row.command}</code>
            {row.description && <small>{row.description}</small>}
          </button>
          <div className="snippet-actions">
            <button type="button" className={'square favorite'+(starred?' starred':'')}
              aria-label={'收藏片段 '+row.name} aria-pressed={starred}
              title={starred?'取消收藏':'收藏片段'} onClick={()=>toggleFavorite(row.id)}>
              <Icon name="star"/>
            </button>
            <Button label={'编辑 '+row.name} icon="edit" onClick={()=>edit(row)}/>
            <Button label={'删除 '+row.name} icon="trash" danger onClick={()=>change({kind:'delete',row})}/>
            <small>{new Date(row.updatedAt).toLocaleDateString('zh-CN')}</small>
          </div>
        </div>
      })}
      <h3>内置巡检示例 <span className="read-only"><Icon name="lock" size={12}/>只读</span></h3>
      {!builtins.length && <div className="hint">没有匹配的示例</div>}
      <div className="snippet-examples" style={{gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,230px),1fr))'}}>
        {builtins.map(row=><button key={row.command} title="填入当前终端" onClick={()=>insert(row)}>
          <Icon name={row.icon} size={17}/><strong>{row.name}</strong>
          <code>{row.command}</code><small>{row.description}</small>
        </button>)}
      </div>
    </div>
    <div className="process-tools">
      <small>按原序导出全部个人片段。JSON 含命令原文，CSV 目录仅含名称、说明和命令字符数。文件为明文，请勿包含敏感信息。</small>
      <span hidden><input type="file" accept=".json,application/json" ref={picker} onChange={e=>{
        const file = e.currentTarget.files?.[0]
        e.currentTarget.value = ''
        if (file) void previewFile(file)
      }}/></span>
      <div style={{flexWrap:'wrap'}}>
        <button disabled={!rows} title={`harbor-snippets v1，最多 2 MiB、${snippetLimit} 条`}
          onClick={()=>picker.current?.click()}><Icon name="upload"/>导入片段</button>
        <button disabled={!rows?.length} onClick={()=>exportAll('json')}><Icon name="download"/>导出全部 JSON</button>
        <button disabled={!rows?.length} onClick={()=>exportAll('csv')} title="导出全部个人片段的目录，不含命令原文">
          <Icon name="download"/>导出目录 CSV
        </button>
      </div>
    </div>
  </Modal>
}
