import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { auditCategories, bytes, type AuditEvent, type AuditSnapshot, type Backend } from './api'
import { Modal } from './Dialogs'
import { Button, Icon } from './Icon'

const pageSize = 80
const clock = new Intl.DateTimeFormat('zh-CN', {
  year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false,
})
const source = (e:AuditEvent) => e.source === 'mcp' ? 'MCP' : '桌面端'
const category = (e:AuditEvent) => Object.hasOwn(auditCategories,e.category) ? auditCategories[e.category] : '其他'

const cancelled = (e:AuditEvent) => e.category === 'sftp' && ['cancelUpload','cancelDownload'].includes(e.action)

function Entry({event:e}:{event:AuditEvent}) {
  const result = cancelled(e) ? '取消' : e.category === 'metrics' ? (e.success ? '恢复' : '超限') : (e.success ? '成功' : '失败')
  const [date,time] = clock.format(e.timestamp).split(' ')
  return <tr>
    <td><time title={clock.format(e.timestamp)}>{time}<small>{date}</small></time></td>
    <td><span title={'进程 ID · '+e.processId} className={'audit-source' + (e.source === 'mcp' ? ' agent' : '')}>
      <Icon name={e.source === 'mcp' ? 'bot' : 'panels'} size={14}/>{source(e)}
    </span><small>{category(e)}</small></td>
    <td><strong>{e.serverName || e.serverId || '—'}</strong>
      {e.serverId && e.serverName && <small className="audit-id" title={e.serverId}>{e.serverId}</small>}
    </td>
    <td>{e.summary}
      {e.tool && <span className="audit-tool">{e.tool === 'unknown' ? '未知工具' : e.tool}</span>}
      {e.fileName && <small>{e.fileName} · {e.sizeBytes == null ? '大小未知' : e.sizeBytes.toLocaleString('zh-CN') + ' 字节'}</small>}
      {e.snippetName && <small>{e.snippetName}</small>}
      {e.command && <code>{e.command}</code>}
    </td>
    <td><span className={'audit-result ' + (e.success ? 'success' : 'failed')}>
      <Icon name={e.success ? 'check' : 'close'} size={13}/>{result}
    </span>{e.durationMs != null && <small>{e.durationMs} ms</small>}</td>
  </tr>
}

export function AuditLog({api,close}:{api:Backend; close:()=>void}) {
  const [snapshot,setSnapshot] = useState<AuditSnapshot>()
  const [busy,setBusy] = useState(true)
  const [confirm,ask] = useState(false)
  const [error,warn] = useState('')
  const [query,search] = useState('')
  const [filter,select] = useState('')
  const [failed,onlyFailed] = useState(false)
  const [page,go] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const reset = () => { search(''); select(''); onlyFailed(false); go(0) }
  const load = useCallback(async()=>{
    setBusy(true); warn('')
    try {
      const data = await api.invoke('read_audit',undefined)
      setSnapshot(data)
      go(0)
    } catch (e) { setSnapshot(undefined); warn(String(e)) }
    finally { setBusy(false) }
  },[api])
  useEffect(()=>{ void load() },[load])
  useEffect(()=>{ list.current?.scrollTo(0,0) },[page,filter,failed,query,snapshot])

  async function clear() {
    if (busy) return
    setBusy(true); warn('')
    try {
      await api.invoke('clear_audit',undefined)
      setSnapshot(undefined); ask(false); reset()
      await load()
    } catch (e) { warn(String(e)); setBusy(false) }
  }

  const needle = query.trim().toLowerCase()
  const matches = useMemo(()=>snapshot?.events.filter(e=>{
    if ((failed && (e.success || cancelled(e))) || (filter && e.category !== filter)) return false
    return !needle || [e.serverId,e.serverName,source(e),String(e.processId),category(e),e.action,e.summary,
      e.tool,e.command,e.fileName,e.snippetName].some(v=>v?.toLowerCase().includes(needle))
  }) ?? [],[snapshot,failed,filter,needle])
  const pages = Math.ceil(matches.length / pageSize)
  const back = () => { if (!busy) { ask(false); warn('') } }
  if (confirm) return <Modal title="清空审计日志" close={back}>
    <p>{api.preview ? '确定清空本页全部模拟记录？' : '确定删除当前日志及上一份轮转日志中的所有记录？'}
      此操作包含被筛选隐藏的记录，无法撤销。清空后会写入一条「日志已清空」记录。</p>
    {error && <div className="warning" role="alert">{error}</div>}
    <footer><button autoFocus disabled={busy} onClick={back}>取消</button>
      <button className="remove" disabled={busy} onClick={()=>void clear()}>确认清空</button></footer>
  </Modal>

  return <Modal title="审计日志" className="audit-panel" close={close}>
    <div className="audit-meta">
      <Icon name="file" size={14}/>
      <span title={snapshot?.path}>{snapshot?.path ?? '审计日志文件'}</span>
      {snapshot && <b title={snapshot.sizeBytes + ' 字节'}>当前 {bytes(snapshot.sizeBytes,2)}</b>}
    </div>
    <div className="snippet-tools audit-tools">
      <div className="search"><Icon name="search"/>
        <input type="search" autoFocus aria-label="搜索审计日志" placeholder="搜索连接、操作、文件名、工具或命令"
          value={query} onChange={e=>{search(e.target.value);go(0)}}/>
      </div>
      <select aria-label="筛选审计类别" value={filter} onChange={e=>{select(e.target.value);go(0)}}>
        <option value="">全部类别</option>
        {Object.entries(auditCategories).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select>
      <label className="check"><input type="checkbox" checked={failed} onChange={e=>{onlyFailed(e.target.checked);go(0)}}/>只看失败</label>
      <Button icon="refresh" label="刷新审计日志" disabled={busy} onClick={()=>void load()}/>
    </div>
    {error && <div className="warning" role="alert">{error}</div>}
    <div ref={list} className="audit-list" aria-busy={busy}>
      <table aria-label="操作记录">
        <thead><tr><th aria-sort="descending">本地时间 ↓</th><th>来源 / 类别</th><th>连接 / ID</th><th>操作说明</th><th>结果</th></tr></thead>
        <tbody>{matches.slice(page*pageSize,(page+1)*pageSize).map((event,i)=><Entry key={i} event={event}/>)}</tbody>
      </table>
      {!error && !matches.length && <div className="hint">
        {busy ? '正在读取日志…' : snapshot?.events.length ? '没有匹配的操作记录' : '暂无操作记录'}
        {!busy && (filter || needle || failed) && <button onClick={reset}>清除筛选</button>}
      </div>}
    </div>
    <footer>
      <button className="danger" disabled={busy || !snapshot} onClick={()=>ask(true)}><Icon name="trash" size={14}/>清空日志</button>
      <small>{api.preview ? '模拟数据 · 仅存于本页内存' : '本机明文 · 尽力记录，写入失败不影响操作'}</small>
      <span className="grow"/>
      <span role="status">{matches.length} / {snapshot?.events.length ?? 0} 条</span>
      {pages > 1 && <>
        <button disabled={!page} onClick={()=>go(page-1)}>上一页</button>
        <span>{page+1} / {pages}</span>
        <button disabled={page+1 >= pages} onClick={()=>go(page+1)}>下一页</button>
      </>}
    </footer>
  </Modal>
}
