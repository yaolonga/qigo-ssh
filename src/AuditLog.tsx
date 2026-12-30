import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { auditCategories, bytes, type AuditEvent, type AuditSnapshot, type Backend } from './api'
import { allAudits, auditCategory, auditCsv, auditFileName, auditJson, auditResult, auditSource, auditTool,
  filterAudit, type AuditFilters, type AuditFormat } from './auditFilter'
import { Modal } from './Dialogs'
import { Button, Icon } from './Icon'

const pageSize = 80
const clock = new Intl.DateTimeFormat('zh-CN', {
  year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false,
})

function Entry({event:e,compact}:{event:AuditEvent; compact:boolean}) {
  const stamp = clock.format(e.timestamp)
  const [date,time] = stamp.split(' ')
  const when = <time title={stamp}>{time}<small>{date}</small></time>
  const source = <>
    <span title={'进程 ID · '+e.processId} className={'audit-source' + (e.source === 'mcp' ? ' agent' : '')}>
      <Icon name={e.source === 'mcp' ? 'bot' : 'panels'} size={14}/>{auditSource(e)}
    </span><small>{auditCategory(e,auditCategories)}</small>
  </>
  const target = <>
    <strong>{e.serverName || e.serverId || '—'}</strong>
    {e.serverId && e.serverName && <small className="audit-id" title={e.serverId}>{e.serverId}</small>}
  </>
  const details = <div title={e.action}>{e.summary}
    {e.tool && <span className="audit-tool">{auditTool(e)}</span>}
    {e.fileName && <small>{e.fileName} · {e.sizeBytes == null ? '大小未知' : e.sizeBytes.toLocaleString('zh-CN') + ' 字节'}</small>}
    {e.snippetName && <small>{e.snippetName}</small>}
    {e.command && <code>{e.command}</code>}
  </div>
  const result = <>
    <span className={'audit-result ' + (e.success ? 'success' : 'failed')}>
      <Icon name={e.success ? 'check' : 'close'} size={13}/>{auditResult(e)}
    </span>{e.durationMs != null && <small>{e.durationMs} ms</small>}
  </>
  if (compact) return <tr><td>{when}{source}{result}</td><td>{target}{details}</td></tr>
  return <tr><td>{when}</td><td>{source}</td><td>{target}</td><td>{details}</td><td>{result}</td></tr>
}

function downloadAudit(events:readonly AuditEvent[], format:AuditFormat) {
  const csv = format === 'csv'
  const blob = new Blob([csv ? auditCsv(events) : auditJson(events)],{
    type:csv ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8',
  })
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  try {
    link.href = url
    link.download = auditFileName(format,new Date())
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    window.setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
}

export function AuditLog({api,close}:{api:Backend; close:()=>void}) {
  const [snapshot,setSnapshot] = useState<AuditSnapshot>()
  const [busy,setBusy] = useState(true)
  const [confirm,ask] = useState(false)
  const [error,warn] = useState('')
  const [filters,setFilters] = useState(allAudits)
  const [now,setNow] = useState(Date.now)
  const [compact,setCompact] = useState(false)
  const [page,go] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  function change(patch:Partial<AuditFilters>) {
    if (snapshot) warn('')
    setFilters(previous=>({...previous,...patch}))
    setNow(Date.now())
    go(0)
  }
  const load = useCallback(async()=>{
    setBusy(true); warn('')
    try {
      const data = await api.invoke('read_audit',undefined)
      setSnapshot(data)
      setNow(Date.now())
      go(0)
    } catch (e) { setSnapshot(undefined); warn(String(e)) }
    finally { setBusy(false) }
  },[api])
  useEffect(()=>{ void load() },[load])
  useEffect(()=>{
    const narrow = window.matchMedia('(max-width: 600px)')
    const resize = ()=>setCompact(narrow.matches)
    resize()
    narrow.addEventListener('change',resize)
    return ()=>narrow.removeEventListener('change',resize)
  },[])
  useEffect(()=>{
    if (filters.range === 'all') return
    const midnight = new Date(now).setHours(24,0,0,0)
    const timer = window.setTimeout(()=>{ setNow(Date.now()); go(0) },midnight-Date.now())
    return ()=>window.clearTimeout(timer)
  },[filters.range,now])
  useEffect(()=>{ list.current?.scrollTo(0,0) },[page,filters,snapshot,now])

  async function clear() {
    if (busy) return
    setBusy(true); warn('')
    try {
      await api.invoke('clear_audit',undefined)
      setSnapshot(undefined); ask(false); change(allAudits)
      await load()
    } catch (e) { warn(String(e)); setBusy(false) }
  }

  const {category,action,result,range,query} = filters
  const actions = useMemo(()=>{
    const names = new Set<string>()
    // Keep the current selection visible even if a refresh drops its last event.
    if (action) names.add(action)
    for (const e of snapshot?.events ?? []) {
      if (e.action && (!category || e.category === category)) names.add(e.action)
    }
    return [...names].sort()
  },[snapshot,category,action])
  const filtered = category || action || result !== 'all' || range !== 'all' || query
  const clearFilters = filtered && <button onClick={()=>change(allAudits)}>清除筛选</button>
  const matches = useMemo(()=>filterAudit(snapshot?.events ?? [],filters,now,auditCategories),[snapshot,filters,now])
  const pages = Math.ceil(matches.length / pageSize)
  function download(format:AuditFormat) {
    if (busy || !matches.length) return
    warn('')
    try { downloadAudit(matches,format) }
    catch { warn('无法启动审计日志下载，请检查浏览器下载设置。') }
  }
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
      <Button icon="refresh" label="刷新审计日志" disabled={busy} onClick={()=>void load()}/>
    </div>
    <div className="snippet-tools audit-tools" style={{flexWrap:'wrap',gap:8,margin:'12px 0 8px'}}>
      <div className="search" style={{flexBasis:210}}><Icon name="search"/>
        <input type="search" autoFocus aria-label="搜索审计日志" placeholder="搜索连接、操作、文件名、工具或命令"
          autoComplete="off" spellCheck={false} value={query} onChange={e=>change({query:e.target.value})}/>
      </div>
      <select aria-label="筛选审计类别" value={category} onChange={e=>change({category:e.target.value})}>
        <option value="">全部类别</option>
        {Object.entries(auditCategories).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select>
      <select aria-label="筛选审计动作" title={action || '全部动作'} style={{flex:'1 1 156px',minWidth:0}}
        value={action} onChange={e=>change({action:e.target.value})}>
        <option value="">全部动作</option>
        {actions.map(name=><option key={name} value={name}>{name}</option>)}
      </select>
      <select aria-label="筛选审计时间范围" style={{width:112}} value={range}
        onChange={e=>change({range:e.target.value as AuditFilters['range']})}>
        <option value="all">全部时间</option>
        <option value="today">今天</option>
        <option value="week">近 7 天</option>
      </select>
      <div className="fields" role="group" aria-label="筛选审计结果">
        <label className="check"><input type="checkbox" checked={result==='failed'}
          onChange={e=>change({result:e.target.checked?'failed':'all'})}/>只看失败</label>
        <label className="check"><input type="checkbox" checked={result==='success'}
          onChange={e=>change({result:e.target.checked?'success':'all'})}/>只看成功</label>
      </div>
    </div>
    <div className="process-tools" style={{margin:'0 0 8px'}}>
      <div>
        <span role="status">{matches.length} / {snapshot?.events.length ?? 0} 条</span>
        {clearFilters}
      </div>
      <div role="group" aria-label="导出全部匹配记录">
        <button disabled={busy || !matches.length} onClick={()=>download('json')}>{!compact && <Icon name="download" size={14}/>}导出 JSON</button>
        <button disabled={busy || !matches.length} onClick={()=>download('csv')}>{!compact && <Icon name="download" size={14}/>}导出 CSV</button>
      </div>
    </div>
    {error && <div className="warning" role="alert">{error}</div>}
    <div ref={list} className="audit-list" aria-busy={busy}>
      <table aria-label="操作记录">
        <thead><tr><th aria-sort="descending">本地时间 ↓</th>
          {compact ? <th style={{width:'auto'}}>连接 / 操作说明</th> :
            <><th>来源 / 类别</th><th>连接 / ID</th><th>操作说明</th><th>结果</th></>}
        </tr></thead>
        <tbody>{matches.slice(page*pageSize,(page+1)*pageSize).map((event,i)=><Entry key={i} event={event} compact={compact}/>)}</tbody>
      </table>
      {!error && !matches.length && <div className="hint" style={{marginTop:compact ? 0 : undefined}}>
        {busy ? '正在读取日志…' : snapshot?.events.length ? <>没有匹配的操作记录{clearFilters}</> : '暂无操作记录'}
      </div>}
    </div>
    <footer style={{flexWrap:'wrap'}}>
      <button className="danger" disabled={busy || !snapshot} onClick={()=>{warn('');ask(true)}}><Icon name="trash" size={14}/>清空日志</button>
      <small>{api.preview ? '模拟数据 · 导出为明文' : '本机明文 · 尽力记录，请妥善保管导出文件'}</small>
      <span className="grow"/>
      {pages > 1 && <div className="fields">
        <button disabled={!page} onClick={()=>go(page-1)}>上一页</button>
        <span>{page+1} / {pages}</span>
        <button disabled={page+1 >= pages} onClick={()=>go(page+1)}>下一页</button>
      </div>}
    </footer>
  </Modal>
}
