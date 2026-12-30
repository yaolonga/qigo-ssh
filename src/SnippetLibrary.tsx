import { useEffect, useRef, useState } from 'react'
import type { Backend, Snippet, SnippetDraft } from './api'
import { Modal } from './Dialogs'
import { Button, Icon } from './Icon'
import { examples, snippetError } from './snippet'
import { utf8Length } from './commandText'

type Text = Omit<SnippetDraft,'id'>
const disconnected = '当前没有活动终端，请先连接服务器。'
type Action = { kind:'edit'; draft:SnippetDraft } | { kind:'delete'; row:Snippet }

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

  async function commit() {
    if (!action || busy) return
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
      <div className="snippet-examples">
        {builtins.map(row=><button key={row.command} title="填入当前终端" onClick={()=>insert(row)}>
          <Icon name={row.icon} size={17}/><strong>{row.name}</strong>
          <code>{row.command}</code><small>{row.description}</small>
        </button>)}
      </div>
    </div>
  </Modal>
}
