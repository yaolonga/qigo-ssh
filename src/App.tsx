import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { address, blank, pinned, requireLogins, requirePins, routeFor, type Backend, type ImportSummary, type Profile, type SshConfigPreview, type Ticket } from './api'
import { SshConfigPanel } from './SshConfigPanel'
import { QuickConnect } from './QuickConnect'
import { filterShortcuts, formatShortcut, groupShortcuts, helpKey, isHelpShortcut, quickKey } from './shortcuts'
import { BroadcastPanel, useBroadcast } from './BroadcastPanel'
import {
  allConnectionFilters, connectionScopeLabels, connectionScopes, filterConnections,
  type ConnectionFilters, type ConnectionScope,
} from './connectionFilter'
import { groupLabel, serverSections, sortServers } from './connectionList'
import { connectionCsv, connectionFileName, connectionSummary } from './connectionSummary'
import { TerminalSearch } from './TerminalSearch'
import { TerminalExport, type TerminalSnapshot } from './TerminalExport'
import { terminalFileName, terminalText } from './terminalText'
import { TerminalPane, phaseLabel, type Controls, type Tab } from './Terminal'
import { TerminalArea } from './TerminalArea'
import { openTab, removeTab, selectTab, splitTab, updateTab, type Workspace } from './terminalLayout'
import { Editor, Login, Modal } from './Dialogs'
import { Button, Icon } from './Icon'
import { Files } from './Panels'
import { Transfers, TransferButton, useTransfers } from './Transfers'
import { HistoryDialog, Metrics, useMetricNotices } from './Metrics'
import { Services } from './Services'
import { Processes } from './Processes'
import { Containers } from './Containers'
import { WslDocker } from './WslDocker.jsx'
import { Ports } from './Ports'
import { Disks } from './Disks'
import { Interfaces } from './Interfaces'
import { SnippetLibrary } from './SnippetLibrary'
import { palettes } from './settings'
import { SettingsPanel, useAppSettings } from './SettingsPanel'
import { AuditLog } from './AuditLog'
import { Fingerprints } from './Fingerprints'
import { CheckButton, useReachability } from './Reachability'
import { Forwards, useForwardStatuses } from './Forwards'
import { forwarding } from './forward'
import './style.css'

type Dialog =
  | { kind:'edit' | 'delete'; profile:Profile }
  | { kind:'forwards'; profile:Profile }
  | { kind:'history'; profile:Profile }
  | { kind:'login'; profiles:Profile[]; actual:string }
  | { kind:'about'; path:string }
  | { kind:'snippets' }
  | { kind:'quick' }
  | { kind:'shortcuts' }
  | { kind:'split' }
  | { kind:'terminalExport'; snapshot:TerminalSnapshot }
  | { kind:'broadcast' }
  | { kind:'settings' }
  | { kind:'audit' }
  | { kind:'wslDocker' }
  | { kind:'transfers' }
  | { kind:'fingerprints' }
  | { kind:'sshConfig'; preview:SshConfigPreview }
  | { kind:'imported'; summary:ImportSummary; refreshFailed:boolean; sshConfig:boolean }

const platform = globalThis.navigator?.platform ?? ''
const helpTitle = '键盘快捷键'
const demoTicket = (p:Profile, profiles=[p]):Ticket => ({fingerprint:p.fingerprint ?? '',profiles,secrets:{}})

function isInputTarget(target:EventTarget|null) {
  return target instanceof Element && !!target.closest('input,textarea,select,[contenteditable],[role="textbox"],.terminal-body,.xterm')
}

function ShortcutHelp({close}:{close:()=>void}) {
  const [query,search] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const matches = filterShortcuts(query)
  const groups = groupShortcuts(matches)
  useLayoutEffect(()=>{
    const panel = input.current?.closest('dialog')
    panel?.setAttribute('aria-label',helpTitle)
    // Close before React removes the dialog so native focus restoration runs.
    return ()=>panel?.close()
  },[])
  useEffect(()=>{ input.current?.focus() },[])

  return <Modal title={helpTitle} className="transfer-panel shortcuts" close={close}>
    <div className="quick-query" style={{marginTop:12}}>
      <Icon name="search" size={18}/>
      <input ref={input} role="searchbox" aria-label="筛选快捷键" autoComplete="off" spellCheck={false}
        placeholder="搜索按键、功能或使用场景" value={query} onChange={e=>search(e.target.value)}/>
    </div>
    <div className="container-summary" style={{margin:'0 3px 8px'}}>
      <span role="status">匹配 {matches.length} 项</span>
      <span>按 <kbd>Esc</kbd> 关闭</span>
    </div>
    <div key={query} className="snippet-results" role="region" aria-label="快捷键列表" tabIndex={0}
      style={{height:'min(480px,60vh)',overflowWrap:'anywhere'}}>
      {!matches.length && <p className="hint">没有匹配的快捷键，请尝试其他关键词。</p>}
      {groups.map(({title,items})=><section key={title}>
        <h3>{title}</h3>
        {items.map(({keys,action,scope})=><div key={action} className="snippet-row"
          style={{flexWrap:'wrap',alignItems:'center',gap:'4px 12px',padding:'9px 12px'}}>
          <div style={{flex:'1 1 260px',minWidth:0}}>
            <strong>{action}</strong>
            <small>{scope}</small>
          </div>
          <div className="fields" style={{flexWrap:'wrap',gap:6}}>
            {keys.map((key,i)=><Fragment key={key}>
              {i>0 && <small>或</small>}
              <kbd style={{fontSize:12,color:'var(--teal)'}}>{formatShortcut(key,platform)}</kbd>
            </Fragment>)}
          </div>
        </div>)}
      </section>)}
    </div>
  </Modal>
}

// A missing upstream hop must not prevent the rest of the inventory from rendering.
function checkEntry(profile:Profile,index:Map<string,Profile>) {
  if (!profile.jumpProfileId) return profile
  try { return routeFor(profile,index)[0] }
  catch { return undefined }
}

function ServerList({servers,ready,notify,children}:{
  servers:readonly Profile[]; ready:boolean; notify:(message:string)=>void; children:React.ReactNode
}) {
  const summary = useMemo(()=>connectionSummary(servers),[servers])
  function exportCsv() {
    if (!servers.length) return
    try {
      const blob = new Blob(['\uFEFF',connectionCsv(servers)],{type:'text/csv;charset=utf-8'})
      const link = document.createElement('a')
      const url = URL.createObjectURL(blob)
      try {
        link.download = connectionFileName(new Date())
        link.href = url
        document.body.append(link)
        link.click()
      } finally {
        link.remove()
        window.setTimeout(()=>URL.revokeObjectURL(url),1000)
      }
    } catch { notify('无法发起连接清单下载，请检查浏览器下载设置。') }
  }

  return <div className="inventory">
    {ready && <details className="inventory-summary">
      <summary>
        <Icon name="down" size={13}/>连接清单
        <span className="grow"/>
        <span>已保存 {summary.total}</span><span>收藏 {summary.favorites}</span>
      </summary>
      <div className="disk-summary" role="group" aria-label="全部已保存连接汇总">
        {summary.total>0 && <>
          <span>分组 {summary.groups}</span>
          <span>带标签 {summary.tagged}</span>
          <span title="按已配置跳板的连接计，含失效引用">经跳板 {summary.viaJump}</span>
          <span title="按已保存的授权开关统计">MCP 授权 {summary.mcp}</span>
          <span>已固定指纹 {summary.fixed}</span>
          <span style={{color:summary.missingJumps ? 'var(--amber)' : undefined}}>失效跳板引用 {summary.missingJumps}</span>
        </>}
        <button type="button" disabled={!summary.total} onClick={exportCsv} aria-describedby="connection-export-note"
          title="导出全部已保存连接，包含筛选隐藏和已折叠的连接" style={{flexBasis:'100%',whiteSpace:'normal'}}>
          <Icon name="download" size={13}/>导出连接清单 CSV
        </button>
        <p id="connection-export-note">{summary.total
          ? '导出全部连接，含明文主机和用户名。不含私钥路径、指纹原文、密码或最近使用时间。'
          : '尚未添加服务器，无法导出连接清单。'}</p>
      </div>
    </details>}
    <div className="serverlist">{children}</div>
  </div>
}

function App({ api }: { api:Backend }) {
  const [servers,setServers] = useState<Profile[]>([])
  const ranked = useMemo(()=>sortServers(servers),[servers])
  const [starring,setStarring] = useState(new Set<string>())
  const index = useMemo(()=>new Map(servers.map(p=>[p.id,p])),[servers])
  const health = useReachability(api,index)
  const {notices,report} = useMetricNotices()
  const runtime = useForwardStatuses(api)
  const forwarded = new Set<string>()
  const forwardPaths = new Set<string>()
  for (const status of runtime.statuses.values()) {
    if (!forwarding(status)) continue
    let id:string | null | undefined = status.rule.profileId
    forwarded.add(id)
    while (id && !forwardPaths.has(id)) {
      forwardPaths.add(id)
      id = index.get(id)?.jumpProfileId
    }
  }
  const shared = useMemo(()=>servers.filter(p=>{
    if (!p.mcp) return false
    try { return routeFor(p,index).every(hop=>hop.username && hop.auth === 'key' && pinned(hop)) }
    catch { return false }
  }),[servers,index])
  const [{tabs,current,pair},setWorkspace] = useState<Workspace>({tabs:[],current:''})
  const [dialog,show] = useState<Dialog>()
  const [message,announce] = useState('')
  const [checking,check] = useState('')
  const [menu,setMenu] = useState('')
  const strip = useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    strip.current?.querySelector('.current')?.scrollIntoView({block:'nearest',inline:'nearest'})
  },[current])
  useLayoutEffect(()=>{
    if (menu) document.querySelector('.server .menu')?.scrollIntoView({block:'nearest'})
  },[menu])
  const [serversOpen,toggleLeft] = useState(true)
  const [statusOpen,toggleRight] = useState(true)
  // Browser windows can be narrower than the desktop minimum. Keep the
  // normal side panel preferences when temporarily using this compact view.
  const [compact,setCompact] = useState<'none'|'left'|'right'>()
  useEffect(()=>{
    const narrow = window.matchMedia('(max-width: 749px)')
    const change = ()=>setCompact(narrow.matches?'none':undefined)
    change()
    narrow.addEventListener('change',change)
    return ()=>narrow.removeEventListener('change',change)
  },[])
  const left = compact ? compact==='left' : serversOpen
  const right = compact ? compact==='right' : statusOpen
  const [statusView,showStatus] = useState<'metrics'|'services'|'processes'|'containers'|'ports'|'disks'|'interfaces'>('metrics')
  const [bottom,toggleBottom] = useState(true)
  const [full,expand] = useState(false)
  const [filters,setFilters] = useState(allConnectionFilters)
  const [collapsed,setCollapsed] = useState(new Set<string>())
  const [ready,setReady] = useState(false)
  const [backupBusy,setBackupBusy] = useState(false)
  const tickets = useRef(new Map<string,Ticket>())
  const controls = useRef(new Map<string,Controls>())
  // A pending settings save can finish just before a frame. Wait for React
  // to remove the modal so the browser no longer treats the panes as inert.
  const settingsOpen = useRef(false)
  useLayoutEffect(()=>{
    if (settingsOpen.current && !dialog) controls.current.get(current)?.focus()
    settingsOpen.current = dialog?.kind==='settings'
  },[dialog,current])
  const broadcast = useBroadcast(api,controls)
  const timer = useRef(0)
  const query = useRef<HTMLInputElement>(null)
  const tab = tabs.find(t => t.id === current)
  const activeJumps = new Set<string>()
  const activeServers = new Set(forwardPaths)
  for (const session of tabs) {
    if (session.phase === 'closed') continue
    activeServers.add(session.profile.id)
    let next = session.profile.jumpProfileId
    while (next && !activeJumps.has(next)) {
      activeJumps.add(next)
      activeServers.add(next)
      next = index.get(next)?.jumpProfileId
    }
  }
  const {matches,counts,groupOptions,tagOptions,filtering} = useMemo(()=>filterConnections(ranked,filters),[ranked,filters])
  const groups = serverSections(matches,collapsed)
  const live = tab?.phase === 'live'

  const notify = useCallback((message:string) => {
    announce(message)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(()=>announce(''),4200)
  },[])
  const preferences = useAppSettings(api,notify)
  const transfers = useTransfers(api)
  function openTransfers() {
    void transfers.refresh()
    show(current=>current ?? {kind:'transfers'})
  }
  const failure = useCallback((e:unknown) => notify(String(e)),[notify])
  const register = useCallback((id:string, control?:Controls) => {
    if (control) controls.current.set(id,control)
    else controls.current.delete(id)
  },[])
  const takeTicket = useCallback((id:string) => {
    const ticket = tickets.current.get(id)
    tickets.current.delete(id)
    if (!ticket) throw Error('需要重新认证')
    return ticket
  },[])
  const update = useCallback((id:string, patch:Partial<Tab>) => {
    if (patch.phase === 'closed') tickets.current.delete(id)
    setWorkspace(prev=>updateTab(prev,id,patch))
    const connected = patch.profile
    if (connected) setServers(prev => prev.map(p => p.id === connected.id ?
      {...p,fingerprint:connected.fingerprint,lastUsedAt:connected.lastUsedAt} : p))
  },[])
  const start = useCallback((profile:Profile, ticket:Ticket) => {
    const id = crypto.randomUUID()
    tickets.current.set(id,ticket)
    setWorkspace(prev=>openTab(prev,{ profile, id, phase:'opening' }))
    show(undefined)
  },[])
  useEffect(() => {
    api.invoke('list_servers',undefined).then(list => {
      setServers(list); setReady(true)
      if (api.preview && list[0]) start(list[0], demoTicket(list[0]))
    }).catch(failure)
  },[api,start,failure])

  function activate(id:string) {
    if (id===current) controls.current.get(id)?.focus()
    else setWorkspace(prev=>selectTab(prev,id))
  }
  function exportTerminal() {
    const term = controls.current.get(current)?.terminal
    if (!tab || !term) { notify('当前没有可导出的终端标签。'); return }
    const snapshot = terminalText(term)
    if (!snapshot.text.trim()) { notify('当前终端没有可导出的文本。'); return }
    show({kind:'terminalExport',snapshot:{...snapshot,profileId:tab.profile.id,fileName:terminalFileName(tab.profile.name)}})
  }
  function closeTab(id:string) {
    tickets.current.delete(id)
    setWorkspace(prev=>removeTab(prev,id))
    if (tabs.length===1) expand(false)
  }
  function updateFilters(change:Partial<ConnectionFilters>) {
    setFilters(current=>({...current,...change}))
    setCollapsed(new Set())
  }
  function resetFilters() {
    updateFilters(allConnectionFilters)
  }
  function toggleGroup(name:string) {
    const next = new Set(collapsed)
    if (next.has(name)) next.delete(name)
    else next.add(name)
    setCollapsed(next)
  }
  async function favoriteServer(p:Profile) {
    const {id} = p
    const favorite = !p.favorite
    setStarring(prev=>new Set(prev).add(id))
    try {
      await api.invoke('set_favorite',{id,favorite})
      setServers(prev=>prev.map(row=>row.id===id ? {...row,favorite} : row))
    } catch (err) { notify('收藏状态保存失败：'+String(err)) }
    finally {
      setStarring(prev=>{const next = new Set(prev);next.delete(id);return next})
    }
  }
  function focusServer() {
    expand(false)
    if (compact) setCompact('left')
    else toggleLeft(true)
    setCollapsed(new Set())
    requestAnimationFrame(()=>query.current?.focus())
  }
  function quickConnect() {
    setMenu('')
    show({kind:'quick'})
  }
  function openShortcuts() {
    // The reachability summary is a native dialog outside App's dialog state.
    if (dialog || checking || backupBusy || document.querySelector('dialog[open]')) return false
    show({kind:'shortcuts'})
    return true
  }
  useEffect(() => {
    const keys = (e:KeyboardEvent) => {
      if (isHelpShortcut(e)) {
        if (isInputTarget(e.target) || isInputTarget(document.activeElement) || !openShortcuts()) return
        e.preventDefault()
        e.stopPropagation()
        return
      }
      if (e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey || !(e.ctrlKey || e.metaKey)) return
      const key = e.key.toLowerCase()
      if (key!=='k' && key!=='f') return
      if (dialog ? !['quick','broadcast','settings','split','shortcuts'].includes(dialog.kind) : key!=='k') return
      e.preventDefault()
      e.stopPropagation()
      if (!dialog && !checking && !backupBusy) quickConnect()
    }
    const escape = (e:KeyboardEvent) => {
      if (!dialog && e.key==='Escape') { expand(false); setMenu('') }
    }
    // Capture before xterm translates Ctrl+K to a control byte.
    window.addEventListener('keydown',keys,true)
    window.addEventListener('keydown',escape)
    return () => {
      window.removeEventListener('keydown',keys,true)
      window.removeEventListener('keydown',escape)
    }
  },[dialog,checking,backupBusy])
  const open = async (p:Profile) => {
    if (compact==='left') setCompact('none')
    const existing = tabs.find(t=>t.profile.id === p.id && t.phase !== 'closed')
    if (existing) { activate(existing.id); return }
    if (checking) return
    check(p.id)
    try {
      const profiles = routeFor(p,index)
      if (profiles.length > 1) requirePins(api,profiles)
      else requireLogins(profiles)
      if (api.preview && pinned(p)) { start(p,demoTicket(p,profiles)); return }
      const actual = p.fingerprint ?? await api.invoke('inspect_host',{id:p.id})
      show({kind:'login',profiles,actual})
    } catch (e) { failure(e) }
    finally { check('') }
  }
  const forwards = (profile:Profile) => show({kind:'forwards',profile})
  const create = () => show({kind:'edit',profile:blank})
  async function imported(summary:ImportSummary, sshConfig:boolean) {
    let refreshFailed = false
    try {
      setServers(await api.invoke('list_servers',undefined))
      resetFilters()
    } catch { refreshFailed = true }
    show({kind:'imported',summary,refreshFailed,sshConfig})
  }
  async function backup(action:'import'|'export'|'sshConfig') {
    if (backupBusy) return
    setBackupBusy(true)
    try {
      if (action === 'export') {
        const now = new Date()
        const date = [now.getFullYear(), now.getMonth()+1, now.getDate()]
          .map(n => String(n).padStart(2,'0')).join('-')
        const count = await api.invoke('export_servers',{date})
        if (count !== null) notify(`已导出 ${count} 条连接。备份包含主机信息和私钥路径，请妥善保管。`)
        return
      }
      if (action === 'sshConfig') {
        const preview = await api.invoke('choose_ssh_config',undefined)
        if (preview) show({kind:'sshConfig',preview})
        return
      }
      const summary = await api.invoke('import_servers',undefined)
      if (summary) await imported(summary,false)
    } catch (e) { failure(e) }
    finally { setBackupBusy(false) }
  }
  const about = () => api.invoke('data_directory',undefined).then(path=>show({kind:'about',path})).catch(failure)
  const close = () => show(undefined)

  // A menu item may own the focus that help must restore on dismissal.
  return <div className="app" onClick={()=>{if (dialog?.kind!=='shortcuts') setMenu('')}}>
    <header className="top">
      <div className="brand"><span className="mark"><Icon name="term" size={22}/></span>Harbor <span>SSH</span></div>
      {api.preview && <span className="demo" title="仅模拟数据，不连接真实服务器">演示模式</span>}
      <div className="launch">
        <button className="primary" onClick={create} title="新建连接" aria-label="新建连接"><Icon name="plus" size={17}/><span>新建连接</span></button>
        <button onClick={quickConnect} disabled={!!checking || backupBusy} title={'快速连接 · '+formatShortcut(quickKey,platform)} aria-label="快速连接">
          <Icon name="bolt"/><span>快速连接</span><kbd>{formatShortcut(quickKey,platform)}</kbd>
        </button>
      </div>
      <button className="top-action" title="命令片段" onClick={()=>show({kind:'snippets'})}><Icon name="bookmark" size={16}/>命令片段</button>
      <button className="top-action fingerprints" title="主机指纹" disabled={!!checking || backupBusy}
        onClick={()=>show({kind:'fingerprints'})}><Icon name="shield" size={16}/>主机指纹</button>
      <button className="top-action audit" title="审计日志" onClick={()=>show({kind:'audit'})}><Icon name="time" size={16}/>审计日志</button>
      <button className="top-action mcp" title="MCP" onClick={about}><Icon name="bot" size={17}/>MCP <span>{shared.length}</span></button>
      <span className="grow"/>
      <div className="layout">
        <Button label="服务器面板" caption="连接" icon="panels" active={left && !full} onClick={()=>{
          expand(false)
          if (compact) setCompact(left?'none':'left')
          else toggleLeft(!left)
        }}/>
        <Button label="文件面板" caption="文件" icon="bottom" active={bottom && !full} onClick={()=>{ expand(false); toggleBottom(!bottom) }}/>
        <Button label="状态面板" caption="监控" icon="stats" active={right && !full} onClick={()=>{
          expand(false)
          if (compact) setCompact(right?'none':'right')
          else toggleRight(!right)
        }}/>
      </div>
      <div className="fields tools">
        <button type="button" className="square" aria-label={helpTitle} aria-haspopup="dialog" aria-keyshortcuts="Control+/ Meta+/"
          title={helpTitle+'（'+formatShortcut(helpKey,platform)+'）'} disabled={!!checking || backupBusy}
          onMouseDown={e=>e.preventDefault()} onClick={e=>{e.stopPropagation();openShortcuts()}}>
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
            <rect x="2" y="5" width="20" height="14" rx="3"/>
            <path strokeLinecap="round" d="M6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15h8"/>
          </svg>
        </button>
        <button className={'square settings-button'+(preferences.loadError?' unreadable':'')} aria-label="应用设置"
          title={preferences.loadError?'应用设置读取失败，点击处理':'应用设置'} disabled={preferences.loading}
          onClick={()=>show({kind:'settings'})}><Icon name="settings" size={18}/></button>
        <Button label="关于与数据目录" icon="info" onClick={about}/>
      </div>
    </header>
    <div className="workspace">
      {left && !full && <aside className="sidebar">
        <header><Icon name="server" size={17}/><h2>服务器</h2><span className="count">{servers.length}</span><span className="grow"/>
          <button className="check-all" disabled={!servers.length || health.busy}
            title="检测全部已保存连接的 TCP 可达性，含筛选外连接。经跳板时只测最外层入口。"
            onClick={()=>void health.run(servers)}><Icon name="pulse" size={14}/>{health.busy ? '检测中…' : '检测全部'}</button>
        </header>
        <div className="search"><Icon name="search" size={15}/><input type="search" ref={query} placeholder="搜索名称或地址"
          value={filters.query} onChange={e=>updateFilters({query:e.target.value})} aria-label="搜索服务器"/>
          {!filters.query && <button className="quick-trigger" title="快速连接" aria-label="打开快速连接面板"
            disabled={!!checking || backupBusy} onClick={quickConnect}><kbd>{formatShortcut(quickKey,platform)}</kbd></button>}</div>
        {/* The reachability summary also mounts a button in this row. */}
        <div className="server-filters" style={{gap:3,marginInline:6}}>
          <select aria-label="筛选分组" title={groupOptions.get(filters.group) ?? '全部分组'} style={{paddingInline:0}}
            value={filters.group} onChange={e=>updateFilters({group:e.target.value})}>
            <option value="" aria-label="全部分组">分组</option>
            {[...groupOptions].map(([value,label])=><option key={value} value={value}>{label}</option>)}
          </select>
          <select aria-label="筛选标签" title={filters.tag || '全部标签'} style={{paddingInline:0}}
            value={filters.tag} onChange={e=>updateFilters({tag:e.target.value})}>
            <option value="" aria-label="全部标签">标签</option>
            {[...tagOptions].map(t=><option key={t} value={t}>{t}</option>)}
          </select>
          <select aria-label="筛选连接范围" style={{flex:1.4,paddingInline:0}} value={filters.scope}
            title={`连接范围 · ${connectionScopeLabels[filters.scope]} ${counts[filters.scope]}，按全部已保存连接计数`}
            onChange={e=>updateFilters({scope:e.target.value as ConnectionScope})}>
            {connectionScopes.map(scope=><option key={scope} value={scope}>{connectionScopeLabels[scope]} {counts[scope]}</option>)}
          </select>
        </div>
        {filtering && <button className="reset-filters" onClick={resetFilters}><Icon name="close" size={13}/>清除筛选</button>}
        <ServerList servers={servers} ready={ready} notify={notify}>
          {groups.map(({name,profiles,continued,total})=><section key={profiles[0].id}>
            <button className="group" aria-expanded={!collapsed.has(name)} onClick={()=>toggleGroup(name)}>
              <Icon name={collapsed.has(name)?'right':'down'} size={13}/>
              <Icon name={collapsed.has(name)?'folder':'folderOpen'} size={15}/>
              <span title={groupLabel(name)}>{groupLabel(name)}{continued?'（续）':''}</span><small>{total}</small>
            </button>
            {!collapsed.has(name) && <div>
              {profiles.map(p=>{
                const jump = p.jumpProfileId && index.get(p.jumpProfileId)
                const entry = checkEntry(p,index)
                const online = tabs.some(t=>t.profile.id === p.id && t.phase === 'live')
                const busy = checking === p.id || tabs.some(t=>t.profile.id === p.id && t.phase === 'opening')
                const inUse = activeServers.has(p.id) || checking === p.id
                const starLabel = p.favorite?'取消收藏':'收藏连接'
                return <div key={p.id} className={'server' + (p.id === tab?.profile.id?' selected':'')}>
                  <button className="connect" title={'连接 ' + address(p)} onClick={()=>open(p)}>
                    <span className="host-icon"><Icon name="server" size={18}/><i className={'dot' + (online?' on':'')}/></span>
                    <span><strong>{p.name}</strong><small>{busy?'连接中…':p.host + ':' + p.port}</small>
                      {!p.username && <span className="missing-user">待补填用户名</span>}
                      {forwarded.has(p.id) && <span className="server-forward"><Icon name="forward" size={12}/>端口转发中</span>}
                      {jump && <span className="server-jump" title={'经 ' + jump.name + ' · ' + address(jump)}>经 {jump.name}</span>}
                    </span>
                  </button>
                  <div className="server-actions">
                    <button className={'square favorite'+(p.favorite?' starred':'')} aria-label={starLabel+' '+p.name}
                      title={starLabel} aria-pressed={!!p.favorite} disabled={starring.has(p.id)}
                      onClick={()=>void favoriteServer(p)}><Icon name="star"/></button>
                    <button className="square more" aria-label={p.name + ' 选项'} onClick={e=>{e.stopPropagation();setMenu(menu === p.id ? '' : p.id)}}><Icon name="more"/></button>
                  </div>
                  {!!p.tags?.length && <span className="server-tags" title={p.tags.join('、')}>{p.tags.join(' · ')}</span>}
                  {entry ? <CheckButton profile={p} entry={entry} check={health.checks.get(p.id)}
                    disabled={health.busy} onClick={()=>void health.run([p])}/>
                    : <span className="health">跳板路径异常，无法确定检测入口</span>}
                  {menu === p.id && <div className="menu">
                    <button disabled={inUse} onClick={()=>show({kind:'edit',profile:p})}><Icon name="edit"/>编辑连接</button>
                    <button disabled={inUse} className="danger" onClick={()=>show({kind:'delete',profile:p})}><Icon name="trash"/>删除连接</button>
                    <button className="open-forwards" onClick={()=>forwards(p)}><Icon name="forward"/>端口转发</button>
                    <button className="open-history" onClick={()=>show({kind:'history',profile:p})}><Icon name="pulse"/>指标历史</button>
                    {inUse && <small>{forwardPaths.has(p.id) ? '请先停止使用此连接的转发' : activeJumps.has(p.id) ? '请先断开经此跳板的连接' : '请先断开连接'}</small>}
                  </div>}
                </div>
              })}
            </div>}
          </section>)}
          {!groups.length && ready && filtering && !!servers.length && <p className="hint">没有匹配的服务器</p>}
        </ServerList>
        <div className="backups">
          <button disabled={backupBusy} onClick={()=>void backup('import')}><Icon name="upload" size={15}/>导入配置</button>
          <button disabled={backupBusy} onClick={()=>void backup('export')}><Icon name="download" size={15}/>导出配置</button>
        </div>
        <button className="open-ssh-config" disabled={backupBusy || !!checking} onClick={()=>void backup('sshConfig')}>
          <Icon name="file" size={15}/>导入 OpenSSH 配置
        </button>
      </aside>}
      <main>
        <div className="tab-strip">
          <div className="tabs" ref={strip}>
            {tabs.map(t=><div key={t.id} className={'tab'+(current===t.id?' current':'')}>
              <button className="tabname" title={t.profile.name+' · '+address(t.profile)+' · '+phaseLabel[t.phase]} aria-current={current===t.id} onClick={()=>activate(t.id)}><i className={'dot'+(t.phase==='live'?' on':'')}/><span>{t.profile.name}</span></button>
              <Button label={'关闭 '+t.profile.name} icon="close" onClick={()=>closeTab(t.id)}/>
            </div>)}
            <Button label="打开连接" icon="plus" onClick={servers.length ? focusServer : create}/>
          </div>
          <button className="export-trigger" title="导出终端文本" aria-label="导出终端文本" aria-haspopup="dialog"
            onMouseDown={e=>e.preventDefault()} onClick={exportTerminal}><Icon name="download"/><span>导出文本</span></button>
          <button className="split-trigger" aria-haspopup={pair?undefined:'dialog'} disabled={tabs.length<2}
            title={pair?'保留当前标签，退出分屏':tabs.length<2?'请先打开至少两个标签':'选择第二个终端窗格'}
            onMouseDown={e=>e.preventDefault()} onClick={()=>{
              if (pair) setWorkspace(({tabs,current})=>({tabs,current}))
              else show({kind:'split'})
            }}>
            <Icon name={pair?'single':'split'}/>{pair?'退出分屏':'分屏'}
          </button>
          <button className="broadcast-trigger" aria-haspopup="dialog" disabled={!!checking || backupBusy}
            onMouseDown={e=>e.preventDefault()} onClick={()=>show({kind:'broadcast'})}>
            <Icon name="broadcast"/>{broadcast.batch ? (broadcast.batch.done?'广播结果':'广播中…') : '命令广播'}
          </button>
        </div>
        <div className="content">
          <div className="center">
            {tab && <header className="toolbar">
              <Icon name="term"/><span title={address(tab.profile)}>{address(tab.profile)}</span>
              <span className="grow"/>
              {index.has(tab.profile.id) && <Button label="端口转发" icon="forward" active={forwarded.has(tab.profile.id)}
                onClick={()=>forwards(index.get(tab.profile.id)!)}/>}
              <TerminalSearch key={current} blocked={!!dialog} getTerminal={()=>controls.current.get(current)?.terminal}/>
              <Button label="清空终端" icon="clear" onClick={()=>controls.current.get(current)?.clear()}/>
              <Button label={full?'恢复布局':'专注终端'} icon={full?'shrink':'expand'} onClick={()=>expand(!full)}/>
              <span className="divider"/>
              <Button label="断开连接" icon="power" danger onClick={()=>closeTab(tab.id)}/>
            </header>}
            <TerminalArea split={!!pair} compact={!!compact}>
              {tabs.map(t=><TerminalPane key={t.id} api={api} tab={t} active={current===t.id} settings={preferences.settings} palette={preferences.palette}
                position={pair?.[0]===t.id?'first':pair?.[1]===t.id?'second':undefined}
                activate={()=>activate(t.id)} reconnect={()=>open(index.get(t.profile.id) ?? t.profile)}
                blockInput={!!dialog} takeTicket={takeTicket} update={update} register={register} error={notify}/>)}
              {!tab && <div className="empty">
                <div className="hero"><Icon name="term" size={41}/></div><h1>Harbor SSH</h1>
                <p>{servers.length ? '从服务器列表中选择一台主机开始会话' : '添加第一台服务器，开始远程会话'}</p>
                <div className="fields">
                  {!!servers.length && <button className="primary" disabled={!!checking || backupBusy} onClick={quickConnect}><Icon name="bolt"/>快速连接</button>}
                  <button className={servers.length?'':'primary'} onClick={create}><Icon name="plus"/>新建连接</button>
                </div>
              </div>}
            </TerminalArea>
            {live && bottom && !full && <Files key={current} sessionId={current} api={api} notify={notify}
              queued={openTransfers} uploaded={transfers.uploaded.get(current)}/>}
          </div>
          <aside className="metrics" data-view={statusView} hidden={!right || full}>
            <div className="status-tabs" role="group" aria-label="状态视图">
              <button aria-pressed={statusView==='metrics'} onClick={()=>showStatus('metrics')}>主机状态</button>
              <button aria-pressed={statusView==='services'} onClick={()=>showStatus('services')}>系统服务</button>
              <button aria-pressed={statusView==='processes'} onClick={()=>showStatus('processes')}>进程状态</button>
              <button aria-pressed={statusView==='containers'} onClick={()=>showStatus('containers')}>容器</button>
              <button aria-pressed={statusView==='ports'} onClick={()=>showStatus('ports')}>端口</button>
              <button aria-pressed={statusView==='disks'} onClick={()=>showStatus('disks')}>磁盘</button>
              <button aria-pressed={statusView==='interfaces'} onClick={()=>showStatus('interfaces')}>网络</button>
            </div>
            {!live && <div className="hint">{tab?.phase==='closed'?'连接已断开':'当前未连接'}，连接后可查看{
              {metrics:'主机状态',services:' systemd 服务状态',processes:'进程状态',containers:' Docker 容器状态',ports:'监听端口',disks:'文件系统容量',interfaces:'网络接口'}[statusView]}。</div>}
            {tabs.map(t=>t.phase==='live' && <Fragment key={t.id}>
              <Metrics api={api} profile={t.profile} sessionId={t.id}
                visible={t.id===current && right && !full && statusView==='metrics'} report={report}/>
              <Services api={api} sessionId={t.id} visible={t.id===current && right && !full && statusView==='services'}/>
              <Processes api={api} sessionId={t.id} visible={t.id===current && right && !full && statusView==='processes'}/>
              <Containers api={api} sessionId={t.id} visible={t.id===current && right && !full && statusView==='containers'}/>
              <Ports api={api} sessionId={t.id} visible={t.id===current && right && !full && statusView==='ports'}/>
              <Disks api={api} sessionId={t.id} visible={t.id===current && right && !full && statusView==='disks'}/>
              <Interfaces api={api} sessionId={t.id} visible={t.id===current && right && !full && statusView==='interfaces'}/>
            </Fragment>)}
          </aside>
        </div>
      </main>
    </div>
    <footer className="bar">
      <span className={live?'success':''}><Icon name="shield" size={14}/>{live?(api.preview?'模拟连接':'已连接'):checking?'核对指纹中':tab?.phase === 'opening'?'正在连接':'未连接'}</span>
      {live && <><span>SSH-2</span><span>{tab.profile.auth === 'key'?'私钥认证':'密码认证'}</span></>}
      <div className="grow"/>
      <button className={compact?'square':undefined} title="本机 WSL 与 Docker" aria-label="本机 WSL 与 Docker"
        style={{color:'var(--teal)'}} aria-haspopup="dialog" disabled={!!checking || backupBusy}
        onClick={()=>show({kind:'wslDocker'})}><Icon name="box" size={14}/>{!compact && 'WSL'}</button>
      <button className="theme-link" title="更换主题" aria-label={'更换主题，当前'+palettes[preferences.palette].name}
        disabled={preferences.loading} onClick={()=>show({kind:'settings'})}>
        <Icon name="palette" size={14}/>{palettes[preferences.palette].name}
      </button>
      <TransferButton state={transfers} open={openTransfers}/>
      {tab?.size && <span>{tab.size.cols} × {tab.size.rows}</span>}
      <span>UTF-8</span><span>xterm-256color</span>
    </footer>
    {message && <button className="toast" role="status" onClick={()=>announce('')}>{message}<Icon name="close" /></button>}
    {notices}
    {dialog?.kind === 'shortcuts' && <ShortcutHelp close={close}/>}
    {dialog?.kind === 'terminalExport' && <TerminalExport api={api} snapshot={dialog.snapshot} close={close}/>}
    {dialog?.kind === 'split' && tab && <Modal className="split-picker" title="选择第二个窗格" close={()=>{
      close()
      requestAnimationFrame(()=>controls.current.get(current)?.focus())
    }}>
      <p>与「<bdi>{tab.profile.name}</bdi>」分屏显示。点击窗格切换当前标签，选择其他标签会退出分屏。</p>
      {tabs.filter(t=>t.id!==current).map(t=><button key={t.id} className="split-option" onClick={()=>{
        setWorkspace(prev=>splitTab(prev,t.id))
        close()
      }}>
        <i className={'dot'+(t.phase==='live'?' on':'')}/>
        <span className="quick-host"><strong>{t.profile.name}</strong><small>{address(t.profile)}</small></span>
        <span>{phaseLabel[t.phase]}</span>
      </button>)}
    </Modal>}
    {dialog?.kind === 'broadcast' && <BroadcastPanel api={api} tabs={tabs} current={current}
      broadcast={broadcast} close={()=>{broadcast.clear();close()}}/>}
    {dialog?.kind === 'quick' && <QuickConnect servers={ranked} close={close} connect={open}
      openIds={new Set(tabs.filter(t=>t.phase!=='closed').map(t=>t.profile.id))}/>}
    {dialog?.kind === 'settings' && <SettingsPanel key={preferences.loadError?'error':'ready'} api={api} state={preferences} close={close}/>}
    {dialog?.kind === 'history' && <HistoryDialog profile={dialog.profile} api={api} close={close}/>}
    {dialog?.kind === 'forwards' && <Forwards api={api} profile={dialog.profile} index={index} runtime={runtime} close={close}/>}
    {dialog?.kind === 'transfers' && <Transfers api={api} state={transfers} close={close}/>}
    {dialog?.kind === 'audit' && <AuditLog api={api} close={close}/>}
    {dialog?.kind === 'wslDocker' && <WslDocker api={api} close={close}/>}
    {dialog?.kind === 'fingerprints' && <Fingerprints api={api} index={index} inUse={activeServers}
      update={setServers} close={close}/>}
    {dialog?.kind === 'snippets' && <SnippetLibrary api={api} close={close}
      target={live ? address(tab.profile) : undefined} fill={(command,name)=>{
        const control = controls.current.get(current)
        if (!live || !control?.fill(command,name)) return false
        close()
        requestAnimationFrame(()=>control.focus())
        return true
      }}/>}
    {dialog?.kind === 'sshConfig' && <SshConfigPanel api={api} initial={dialog.preview} close={close}
      done={summary=>imported(summary,true)}/>}
    {dialog?.kind === 'imported' && <Modal title={dialog.sshConfig?'OpenSSH 导入完成':'配置导入完成'} close={close}>
      <p>已导入 {dialog.summary.imported} 条连接，跳过 {dialog.summary.skipped} 条{dialog.sshConfig?'':'重复连接'}。</p>
      {dialog.sshConfig
        ? <p>新连接未固定指纹，MCP 已关闭。使用前请补填缺失的用户名，检查私钥路径并独立核对主机指纹。经跳板访问须先为整条路径固定指纹。</p>
        : <p>连接前请通过可信渠道核对备份中的主机指纹及其来源，并检查本机私钥路径。新导入的连接已关闭 MCP，如需共享请在本机编辑连接并重新授权。</p>}
      {dialog.refreshFailed && <div className="warning">导入已完成，列表刷新失败。请重新启动客户端。</div>}
      <footer><button className="primary" onClick={close}>知道了</button></footer>
    </Modal>}
    {dialog?.kind === 'edit' && <Editor original={dialog.profile} servers={servers} api={api} close={close} done={(p,revoke)=>{
      const oldProfile = dialog.profile
      if (oldProfile.id && (oldProfile.name !== p.name || oldProfile.host !== p.host ||
          oldProfile.port !== p.port || oldProfile.jumpProfileId !== p.jumpProfileId)) health.invalidate(p.id)
      setServers(list=>list.some(v=>v.id===p.id)?list.map(v=>v.id===p.id?p:v):[...list,p])
      if (revoke) api.invoke('list_servers',undefined).then(setServers).catch(failure)
      const old = tabs.find(t=>t.profile.id===p.id)
      if (old) closeTab(old.id)
      resetFilters();close();notify('已保存 ' + p.name)
    }}/>}
    {dialog?.kind === 'login' && <Login profiles={dialog.profiles} actual={dialog.actual} close={close} preview={api.preview}
      start={ticket=>start(dialog.profiles[dialog.profiles.length-1],ticket)}/>}
    {dialog?.kind === 'delete' && <Modal title="删除连接" close={close}>
      <p>确定删除「{dialog.profile.name}」及其收藏、最近使用时间、主机指纹和全部指标历史？本地私钥文件将保留。</p>
      <footer><button onClick={close}>取消</button><button className="remove" onClick={()=>{
        const id = dialog.profile.id
        api.invoke('delete_server',{id}).then(()=>{
          health.invalidate(id)
          setServers(rows=>rows.filter(p=>p.id!==id))
          resetFilters()
          const old = tabs.find(t=>t.profile.id===id)
          if (old) closeTab(old.id)
          close()
        }).catch(e=>{close();failure(e)})
      }}>确认删除</button></footer>
    </Modal>}
    {dialog?.kind === 'about' && <Modal title="Harbor SSH · MCP 接入" close={close}>
      <p>桌面端数据目录</p><code>{dialog.path}</code>
      <p>在外部 AI 客户端启动 ops-mcp，将 HARBOR_SSH_DATA 指向上面的目录。目标须明确授权，目标和每台跳板机都须使用私钥并固定指纹。</p>
      <b>已授权主机</b>
      <p>{shared.map(p=>p.name).join('、') || '暂无'}</p>
      <p>可用工具包括列出服务器、只读白名单命令、主机状态与 SFTP 目录。详细配置见 README。</p>
      <footer><button className="primary" onClick={close}>知道了</button></footer>
    </Modal>}
  </div>
}
export default App
