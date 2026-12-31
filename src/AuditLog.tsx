import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { auditCategories, bytes, type AuditEvent, type AuditSnapshot, type Backend } from './api'
import { allAudits, auditCategory, auditCsv, auditFileName, auditJson, auditResult, auditSource, auditTool,
  filterAudit, type AuditFilters, type AuditFormat } from './auditFilter'
import { auditColumns, nextAuditSort, sortAudit, validAuditTime, type AuditColumn, type AuditSort } from './auditSort'
import { auditSummary, auditSummaryCsv, auditSummaryFileName } from './auditSummary'
import { auditCategorySummary, filterAuditGroup, type AuditGroup } from './auditCategorySummary'
import { auditTrend } from './auditTrend'
import { Modal } from './Dialogs'
import { Button, Icon } from './Icon'

type LoadedAudit = AuditSnapshot & {loadedAt:number}
type DetailFilters = AuditFilters & {group:AuditGroup|null}
type GroupControls = {group:AuditGroup|null; onGroup:(group:AuditGroup|null)=>void}

const allDetails:DetailFilters = {...allAudits,group:null}
const pageSize = 80
const sortColumns = Object.keys(auditColumns) as AuditColumn[]
const clock = new Intl.DateTimeFormat('zh-CN', {
  year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false,
})

function Entry({event:e,compact}:{event:AuditEvent; compact:boolean}) {
  const stamp = validAuditTime(e.timestamp) ? clock.format(e.timestamp) : ''
  const [date,time] = stamp.split(' ')
  const when = stamp ? <time title={stamp}>{time}<small>{date}</small></time> : <span>无效时间</span>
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

function downloadAudit(content:string, format:AuditFormat, fileName:string) {
  const blob = new Blob([content],{
    type:format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8',
  })
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  try {
    link.href = url
    link.download = fileName
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    window.setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
}

function Trend({snapshot}:{snapshot:LoadedAudit}) {
  const {days,peak,streak,invalidTime,outside} = useMemo(()=>auditTrend(snapshot.events,snapshot.loadedAt),[snapshot])
  return <details className="history-details" style={{overflowWrap:'anywhere'}}>
    <summary style={{flexWrap:'wrap',gap:'2px 10px',padding:'4px 0'}}>
      <Icon name="down" size={14}/>近 {days.length} 日趋势
      {peak ? <span>峰值 {peak.date} · {peak.total} 条</span> : <span>时段内无记录</span>}
      {streak && <span style={{color:'var(--error)'}}>最长连续 {streak.days} 天有失败</span>}
      {invalidTime>0 && <span>无效时间 {invalidTime} 条</span>}
      {outside>0 && <span>时段外 {outside} 条</span>}
    </summary>
    <div>截至读取时，按本地日期统计。条长表示当天总量，失败率按当天总数（含取消）计算。</div>
    {streak && <div>{streak.start} 至 {streak.end} 每天都有失败记录。</div>}
    {days.map(day=><div key={day.date} className="disk-summary"
      style={{margin:'3px 0',gap:'2px 12px',fontVariantNumeric:'tabular-nums'}}>
      <div style={{flex:'1 1 180px',alignItems:'center',gap:8}}>
        <time dateTime={day.date}>{day.date}</time>
        <div className="disk-track grow" aria-hidden="true" style={{margin:0}}>
          <div style={{width:day.total*100/(peak?.total ?? 1)+'%',background:'var(--teal)'}}/>
        </div>
        <span style={{minWidth:'8ch',textAlign:'right'}}>{day.total} 条</span>
      </div>
      <div style={{flex:'1 1 300px',flexWrap:'wrap',justifyContent:'space-between'}}>
        <span>成功 {day.success}</span>
        <span style={{color:day.failed ? 'var(--error)' : undefined}}>失败 {day.failed}</span>
        <span>取消 {day.cancelled}</span>
        <span>失败率 {day.failureRate}%</span>
      </div>
    </div>)}
  </details>
}

function CategorySummary({events,group,onGroup}:{events:AuditEvent[]} & GroupControls) {
  const {categories,sources,topFailures} = useMemo(()=>auditCategorySummary(events),[events])
  function rows(by:AuditGroup['by'], label:string, items:typeof categories) {
    return <div className="disk-summary" role="group" aria-label={label+'汇总'}
      style={{margin:'5px 0',gap:2,fontVariantNumeric:'tabular-nums'}}>
      <b>{label}</b>
      {items.map(({name,total,success,failed,cancelled,invalid,successRate})=>{
        const active = group?.by===by && group.name===name
        if (!total && !active && by==='category') return null
        return <button key={name} type="button" aria-pressed={active} disabled={!total && !active}
          style={{width:'100%',display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(94px,100%),1fr))',
            gap:'2px 5px',whiteSpace:'normal',textAlign:'left',fontSize:'inherit'}}
          onClick={()=>onGroup(active ? null : {by,name})}>
          <strong>{name}</strong><span>总数 {total}</span><span>成功 {success}</span>
          <span style={{color:failed ? 'var(--error)' : undefined}}>失败 {failed}</span>
          <span>取消 {cancelled}</span><span>成功率 {successRate}%</span>
          {invalid>0 && <span>结果异常 {invalid}</span>}
        </button>
      })}
    </div>
  }
  return <details className="history-details" style={{overflowWrap:'anywhere'}}>
    <summary style={{flexWrap:'wrap',gap:'2px 10px',padding:'4px 0'}}>
      <Icon name="down" size={14}/>分类汇总
      {topFailures.length ? <span>失败最多 · {topFailures.map(row=>row.name+' '+row.failed+' 条').join('、')}</span>
        : <span>暂无失败</span>}
    </summary>
    <div>成功率按各组总数（含取消）计算。选择一行可进一步筛选明细，再点一次取消。</div>
    {rows('category','类别',categories)}
    {rows('source','来源',sources)}
  </details>
}

function Summary({snapshot,busy,warn,...controls}:{
  snapshot?:LoadedAudit; busy:boolean; warn:(message:string)=>void
} & GroupControls) {
  const stats = useMemo(()=>auditSummary(snapshot?.events ?? [],auditCategories),[snapshot])
  const unavailable = busy ? '正在读取日志，暂时无法导出汇总。'
    : !snapshot ? '未能读取日志，无法导出汇总。'
    : !stats.total ? '已加载 0 条记录，暂无可导出的汇总。' : ''
  function download() {
    if (unavailable) return
    warn('')
    try { downloadAudit('\uFEFF'+auditSummaryCsv(stats),'csv',auditSummaryFileName(new Date())) }
    catch { warn('无法启动审计汇总下载，请检查浏览器下载设置。') }
  }
  return <section aria-label="审计日志汇总" aria-busy={busy}
    style={{marginTop:8,padding:'6px 10px',background:'var(--card)',border:'1px solid var(--border)',borderRadius:8}}>
    <div className="disk-summary" style={{margin:0,fontSize:12}}>
      {unavailable ? <span>{unavailable}</span> :
        <div style={{flexWrap:'wrap',gap:'3px 12px',color:'var(--label)'}}>
          <strong>已加载 {stats.total} 条</strong>
          <span className="success">成功 {stats.success.count}</span>
          <span style={{color:stats.failed.count ? 'var(--error)' : undefined}}>失败 {stats.failed.count}</span>
          {stats.cancelled.count > 0 && <span>取消 {stats.cancelled.count}</span>}
          <span>成功率 <b>{stats.success.percent}%</b></span>
          {stats.sources.map(({name,count})=><span key={name}>{name} {count}</span>)}
        </div>}
      <button disabled={!!unavailable} onClick={download} title={unavailable || '导出全部已加载记录的汇总'}>
        <Icon name="download" size={14}/>导出汇总 CSV
      </button>
    </div>
    {!unavailable && snapshot && <>
      <div className="container-summary" style={{margin:'3px 0',justifyContent:'flex-start',columnGap:12}}>
        <b>类别</b>
        {stats.categories.filter(item=>item.count).map(({name,count})=><span key={name}>{name} {count}</span>)}
      </div>
      <CategorySummary events={snapshot.events} {...controls}/>
      <Trend snapshot={snapshot}/>
      <small style={{color:'var(--detail)'}}>按全部已加载记录统计，不受筛选、排序或分页影响。汇总 CSV 仅含计数和占比，不含逐条明细。</small>
    </>}
  </section>
}

export function AuditLog({api,close}:{api:Backend; close:()=>void}) {
  const [snapshot,setSnapshot] = useState<LoadedAudit>()
  const [busy,setBusy] = useState(true)
  const [confirm,ask] = useState(false)
  const [error,warn] = useState('')
  const [filters,setFilters] = useState(allDetails)
  const [sort,setSort] = useState<AuditSort>(null)
  const [now,setNow] = useState(Date.now)
  const [compact,setCompact] = useState(false)
  const [page,go] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  function change(patch:Partial<DetailFilters>) {
    if (snapshot) warn('')
    setFilters(previous=>({...previous,...patch}))
    setNow(Date.now())
    go(0)
  }
  function order(next:AuditSort) {
    setSort(next)
    go(0)
  }
  const load = useCallback(async()=>{
    setBusy(true); warn('')
    try {
      const data = await api.invoke('read_audit',undefined)
      const loadedAt = Date.now()
      setSnapshot({...data,loadedAt})
      setNow(loadedAt)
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
  useEffect(()=>{ list.current?.scrollTo(0,0) },[page,filters,sort,snapshot,now])

  async function clear() {
    if (busy) return
    setBusy(true); warn('')
    try {
      await api.invoke('clear_audit',undefined)
      setSnapshot(undefined); ask(false); change(allDetails)
      await load()
    } catch (e) { warn(String(e)); setBusy(false) }
  }

  const {category,action,result,range,query,source='all',group} = filters
  const actions = useMemo(()=>{
    const names = new Set<string>()
    // Keep the current selection visible even if a refresh drops its last event.
    if (action) names.add(action)
    for (const e of snapshot?.events ?? []) {
      if (e.action && (!category || e.category === category)) names.add(e.action)
    }
    return [...names].sort()
  },[snapshot,category,action])
  const filtered = category || action || result !== 'all' || range !== 'all' || query || source !== 'all' || group
  const clearFilters = filtered && <button onClick={()=>change(allDetails)}>清除筛选</button>
  const filteredEvents = useMemo(()=>filterAuditGroup(
    filterAudit(snapshot?.events ?? [],filters,now,auditCategories),group,
  ),[snapshot,filters,now,group])
  const matches = useMemo(()=>sortAudit(filteredEvents,sort),[filteredEvents,sort])
  const pages = Math.ceil(matches.length / pageSize)
  const disabled = busy || !matches.length
  const firstColumn = compact && sort ? sort.column : 'timestamp'
  function heading(column:AuditColumn, label:string) {
    const active = sort?.column===column
    return <th aria-sort={active ? (sort.descending?'descending':'ascending') : undefined}>
      {label}{active && (sort.descending?' ↓':' ↑')}
    </th>
  }
  function download(format:AuditFormat) {
    if (disabled) return
    warn('')
    try { downloadAudit(format==='csv' ? auditCsv(matches) : auditJson(matches),format,auditFileName(format,new Date())) }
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

  // Wrapped controls can exceed a short window. Keep the title and pager reachable.
  const body = <div style={{display:'flex',flexDirection:'column',flex:1,overflowY:'auto'}}>
    <div className="audit-meta">
      <Icon name="file" size={14}/>
      <span title={snapshot?.path}>{snapshot?.path ?? '审计日志文件'}</span>
      {snapshot && <b title={snapshot.sizeBytes + ' 字节'}>当前 {bytes(snapshot.sizeBytes,2)}</b>}
      <Button icon="refresh" label="刷新审计日志" disabled={busy} onClick={()=>void load()}/>
    </div>
    <Summary snapshot={snapshot} busy={busy} warn={warn} group={group} onGroup={group=>change({group})}/>
    <div className="snippet-tools audit-tools" style={{flexWrap:'wrap',gap:8,margin:'8px 0 6px'}}>
      <div className="search" style={{flexBasis:compact ? 210 : 124}}><Icon name="search"/>
        <input type="search" autoFocus aria-label="搜索审计日志" placeholder="搜索连接、操作、文件名、工具或命令"
          autoComplete="off" spellCheck={false} value={query} onChange={e=>change({query:e.target.value})}/>
      </div>
      <select aria-label="筛选审计类别" value={category} onChange={e=>change({category:e.target.value})}>
        <option value="">全部类别</option>
        {Object.entries(auditCategories).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select>
      <select aria-label="筛选审计来源" style={{width:88}} value={source}
        onChange={e=>change({source:e.target.value as AuditFilters['source']})}>
        <option value="all">全部来源</option>
        <option value="desktop">桌面端</option>
        <option value="mcp">MCP</option>
      </select>
      <select aria-label="筛选审计动作" title={action || '全部动作'} style={{flex:compact ? '1 1 156px' : '1 1 100px',minWidth:0}}
        value={action} onChange={e=>change({action:e.target.value})}>
        <option value="">全部动作</option>
        {actions.map(name=><option key={name} value={name}>{name}</option>)}
      </select>
      <select aria-label="筛选审计时间范围" style={{width:100}} value={range}
        onChange={e=>change({range:e.target.value as AuditFilters['range']})}>
        <option value="all">全部时间</option>
        <option value="today">今天</option>
        <option value="week">近 7 天</option>
      </select>
      <div className="fields" role="group" aria-label="筛选审计结果" style={{gap:6}}>
        <label className="check"><input type="checkbox" checked={result==='failed'}
          onChange={e=>change({result:e.target.checked?'failed':'all'})}/>只看失败</label>
        <label className="check"><input type="checkbox" checked={result==='success'}
          onChange={e=>change({result:e.target.checked?'success':'all'})}/>只看成功</label>
      </div>
    </div>
    <div className="process-tools" style={{margin:'0 0 6px',fontSize:12}}>
      <div style={{flexWrap:'wrap'}}>
        <span role="status">{matches.length} / {snapshot?.events.length ?? 0} 条</span>
        {group && <button type="button" aria-label={'取消汇总筛选 '+group.name}
          onClick={()=>change({group:null})}>汇总筛选 · {group.name} ×</button>}
        {clearFilters}
      </div>
      <div role="group" aria-label="审计日志排序" style={{flexWrap:'wrap'}}>
        排序
        <button type="button" aria-pressed={!sort} disabled={disabled} title="恢复日志原序，通常从新到旧"
          onClick={()=>order(null)}>默认</button>
        {sortColumns.map(column=>{
          const {label,hint} = auditColumns[column]
          const active = sort?.column===column
          const next = nextAuditSort(sort,column)
          return <button key={column} type="button" data-sort={column} aria-pressed={active} disabled={disabled}
            aria-label={label+(active ? (sort.descending?'，当前降序':'，当前升序') : '')}
            title={'按'+label+(next.descending?'降序':'升序')+'排列。'+hint}
            onClick={()=>order(next)}>{label}{active && (sort.descending?' ↓':' ↑')}</button>
        })}
      </div>
      <div role="group" aria-label="导出全部匹配记录">
        <button disabled={disabled} onClick={()=>download('json')}>{!compact && <Icon name="download" size={14}/>}导出 JSON</button>
        <button disabled={disabled} onClick={()=>download('csv')}>{!compact && <Icon name="download" size={14}/>}导出 CSV</button>
      </div>
    </div>
    {error && <div className="warning" role="alert">{error}</div>}
    <div ref={list} className="audit-list" aria-busy={busy} style={{minHeight:compact ? 'min(150px,26vh)' : 'min(150px,20vh)'}}>
      <table aria-label="操作记录">
        <thead><tr>
          {heading(firstColumn,firstColumn==='timestamp' ? '本地时间' : '时间 / '+auditColumns[firstColumn].label)}
          {compact ? <th style={{width:'auto'}}>连接 / 操作说明</th> :
            <>{heading('category','来源 / 类别')}<th>连接 / ID</th><th>操作说明</th>{heading('result','结果')}</>}
        </tr></thead>
        <tbody>{matches.slice(page*pageSize,(page+1)*pageSize).map((event,i)=><Entry key={i} event={event} compact={compact}/>)}</tbody>
      </table>
      {!error && !matches.length && <div className="hint" style={{marginTop:0}}>
        {busy ? '正在读取日志…' : snapshot?.events.length ? <>没有匹配的操作记录{clearFilters}</> : '暂无操作记录'}
      </div>}
    </div>
  </div>

  return <Modal title="审计日志" className="audit-panel" close={close}>
    {body}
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
