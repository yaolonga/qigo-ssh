import { useEffect, useRef, useState } from 'react'
import type { Backend, Snippet, SnippetDraft } from './api'
import { Modal } from './Dialogs'
import { Button, Icon } from './Icon'
import {
  examples, readSnippetFile, saveSnippetImport, serializeSnippets, snippetError,
  snippetLimit, type SnippetPreview,
} from './snippet'
import { utf8Length } from './commandText'

type Text = Omit<SnippetDraft,'id'>
const disconnected = '当前没有活动终端，请先连接服务器。'
type Action = { kind:'edit'; draft:SnippetDraft } | { kind:'delete'; row:Snippet }
  | { kind:'import'; preview:SnippetPreview }

const pageSize = 50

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
  const [loadError,setLoadError] = useState('')
  const [query,search] = useState('')
  const [action,setAction] = useState<Action>()
  const [busy,setBusy] = useState(false)
  const [error,warn] = useState('')
  const searchBox = useRef<HTMLInputElement>(null)
  const picker = useRef<HTMLInputElement>(null)

  useEffect(()=>{
    api.invoke('list_snippets',undefined)
      .then(list=>setRows(list.sort((a,b)=>b.updatedAt-a.updatedAt)))
      .catch(e=>setLoadError(String(e)))
  },[api])
  useEffect(()=>{
    if (!action) searchBox.current?.focus()
  },[action])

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
  function exportAll() {
    if (!rows) return
    warn('')
    try {
      const file = new Blob([serializeSnippets(rows)],{type:'application/json;charset=utf-8'})
      const link = document.createElement('a')
      link.download = 'harbor-snippets-v1.json'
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
        search('')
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
        search('')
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
  const needle = query.trim().toLowerCase()
  const matches = (row:Text) => [row.name,row.command,row.description].some(s=>s.toLowerCase().includes(needle))
  const mine = rows?.filter(matches)
  const builtins = examples.filter(matches)

  return <Modal title="命令片段库" close={close} className="snippet-library">
    <div className="snippet-tools">
      <div className="search"><Icon name="search"/>
        <input type="search" aria-label="搜索片段" ref={searchBox} value={query}
          placeholder="搜索名称、命令或说明" onChange={e=>search(e.target.value)}/>
      </div>
      <button className="primary" disabled={!rows} onClick={()=>edit({id:'',name:'',command:'',description:''})}>
        <Icon name="plus"/>新建片段
      </button>
    </div>
    <div className="snippet-target" role="status">
      {error || !target ? <span className="unavailable">{error || disconnected}</span> :
        <><Icon name="term"/><strong title={target}>{target}</strong><span>点击填入，核对后自行回车</span></>}
    </div>
    <div className="snippet-results">
      <h3>我的片段 {mine && <span className="count">{mine.length}</span>}
        {api.preview && <small>仅存于内存，刷新后清空</small>}</h3>
      {loadError && <div role="alert" className="warning">{loadError}</div>}
      {!rows && !loadError && <div className="hint">正在读取片段…</div>}
      {mine?.length===0 && <div className="hint">{needle?'没有匹配的个人片段':'还没有收藏的命令，可以新建片段或使用下方示例'}</div>}
      {mine?.map(row=><div className="snippet-row" key={row.id}>
        <button className="snippet-fill" title="填入当前终端" onClick={()=>insert(row)}>
          <strong>{row.name}</strong>
          <code className="snippet-command">{row.command}</code>
          {row.description && <small>{row.description}</small>}
        </button>
        <div className="snippet-actions">
          <Button label={'编辑 '+row.name} icon="edit" onClick={()=>edit(row)}/>
          <Button label={'删除 '+row.name} icon="trash" danger onClick={()=>change({kind:'delete',row})}/>
          <small>{new Date(row.updatedAt).toLocaleDateString('zh-CN')}</small>
        </div>
      </div>)}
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
      <small>仅个人片段 · 明文 JSON，请勿包含敏感信息</small>
      <span hidden><input type="file" accept=".json,application/json" ref={picker} onChange={e=>{
        const file = e.currentTarget.files?.[0]
        e.currentTarget.value = ''
        if (file) void previewFile(file)
      }}/></span>
      <div>
        <button disabled={!rows} title={`harbor-snippets v1，最多 2 MiB、${snippetLimit} 条`}
          onClick={()=>picker.current?.click()}><Icon name="upload"/>导入片段</button>
        <button disabled={!rows} onClick={exportAll}><Icon name="download"/>导出全部</button>
      </div>
    </div>
  </Modal>
}
