import { useCallback, useEffect, useRef, useState } from 'react'
import { bytes, type Backend, type Listing, type Entry } from './api'
import { Button, Icon } from './Icon'

type Props = { api: Backend; sessionId: string }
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
    {err && <div className="warning">{err}</div>}
    <div className="tablewrap">
      <table><thead><tr><th><div className="file-choice"><input type="checkbox" aria-label="全选普通文件"
        checked={!!files.length && chosen.length===files.length} disabled={!files.length || loading}
        onChange={e=>select(new Set(e.target.checked?files.map(f=>f.name):[]))}/>名称</div></th><th>大小</th><th>修改时间</th><th aria-label="操作"/></tr></thead>
        <tbody>{dir?.files.map(file => <tr key={file.name}>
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
          <td>{file.kind === 'file' ? bytes(file.size) : '—'}</td>
          <td>{modifiedAt(file.modified)}</td>
          <td>{file.kind === 'file' && <Button label={'下载 ' + file.name} icon="download" disabled={picking || loading} onClick={() => void enqueue([file])} />}</td>
        </tr>)}</tbody>
      </table>
      {loading && <div className="hint">正在读取目录…</div>}
      {!loading && !err && !dir?.files.length && <div className="hint">空目录</div>}
      {dir?.truncated && <div className="warning">仅显示前 1,000 个条目</div>}
    </div>
  </section>
}

function modifiedAt(seconds: number | null) {
  if (seconds === null || !Number.isFinite(seconds) || Math.abs(seconds) > 8.64e12) return '—'
  return time.format(seconds * 1000)
}
