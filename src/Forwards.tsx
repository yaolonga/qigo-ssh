import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { address, requirePins, routeFor, type Backend, type ForwardRule, type ForwardStatus, type Profile } from './api'
import { Login, Modal } from './Dialogs'
import { Button, Icon } from './Icon'
import { endpoint, forwarding, forwardNames, listenAddr, loopbackHosts, validateForward } from './forward'
import { forwardFileName, forwardJson, type ForwardFilters } from './forwardList'
import { nextForwardSort, type ForwardSort } from './forwardSort'
import { allForwardFilters, filterForwardHealth, forwardHealth, forwardRiskLabels, type ForwardRiskFilter } from './forwardHealth'

const sortColumns = [
  {column:'name',label:'名称',hint:'按规则原名比较，区分大小写'},
  {column:'type',label:'类型',hint:'升序依次为本地、远程、动态，未知类型始终排最后'},
  {column:'phase',label:'状态',hint:'升序依次为运行中、启动中、已停止、出错，未知状态始终排最后'},
] as const

export function useForwardStatuses(api:Backend) {
  const [statuses,setStatuses] = useState(new Map<string,ForwardStatus>())
  const [error,setError] = useState('')
  const serial = useRef(0)
  const refresh = useCallback(async()=>{
    const request = ++serial.current
    try {
      const list = await api.invoke('forward_statuses',undefined)
      if (request !== serial.current) return
      setStatuses(new Map(list.map(s=>[s.rule.id,s])))
      setError('')
    } catch (e) {
      if (request === serial.current) setError(String(e))
    }
  },[api])
  useEffect(()=>{ void refresh() },[refresh])
  const active = [...statuses.values()].some(forwarding)
  useEffect(()=>{
    if (!active && !error) return
    const timer = window.setInterval(()=>void refresh(),900)
    return ()=>clearInterval(timer)
  },[active,error,refresh])
  return {statuses,error,refresh}
}

type Action =
  | { kind:'edit' | 'delete'; rule:ForwardRule }
  | { kind:'login'; rule:ForwardRule; profiles:Profile[] }

const typeLabel = (r:ForwardRule) => r.type === 'dynamic' ? '动态转发 SOCKS5'
  : r.type==='local' || r.type==='remote' ? forwardNames[r.type] : '未知类型'
const ruleName = (r:ForwardRule) => typeof r.name==='string' && r.name.trim() ? r.name : '未命名规则'
function displayEndpoint(host:string,port:number) {
  if (typeof host!=='string' || !host.trim() || !Number.isFinite(port)) return '—'
  return endpoint(host,port)
}
function mapping(r:ForwardRule) {
  const local = displayEndpoint(r.localHost,r.localPort)
  if (r.type === 'remote') return '服务器 ' + (Number.isFinite(r.remotePort) ? listenAddr(r) : '—') + ' → 本机 ' + local
  return r.type === 'local' ? local + ' → ' + displayEndpoint(r.targetHost,r.targetPort) : local
}

function downloadForwards(rules:readonly ForwardRule[]) {
  const file = new Blob([forwardJson(rules)],{type:'application/json;charset=utf-8'})
  const link = document.createElement('a')
  const url = URL.createObjectURL(file)
  try {
    link.href = url
    link.download = forwardFileName(new Date())
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    window.setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
}

function Status({ status }: {status?:ForwardStatus}) {
  if (status?.phase === 'stopped' && status.message)
    return <small className="forward-error">已停止 · {status.message}</small>
  if (status?.phase === 'error') return <small className="forward-error">出错 · {status.message}</small>
  if (status?.phase === 'starting') return <small className="forward-opening">启动中…</small>
  if (status?.phase === 'running') return <>
    <small className="success">
      <i className="dot on"/>运行中 · {status.rule.type === 'remote' ? '服务器监听' : '监听'} {status.listenAddr} · 活动连接 {status.activeConnections}
    </small>
    {status.lastError && <small className="forward-error">{status.lastError}</small>}
  </>
  return <small>已停止</small>
}

export function Forwards({ api, profile, index, runtime, close }: {
  api:Backend; profile:Profile; index:Map<string,Profile>; runtime:ReturnType<typeof useForwardStatuses>; close:()=>void
}) {
  const [rules,setRules] = useState<ForwardRule[]>()
  const [loadError,setLoadError] = useState('')
  const [error,warn] = useState('')
  const [action,setAction] = useState<Action>()
  const [busy,setBusy] = useState(false)
  const [filters,setFilters] = useState(allForwardFilters)
  const [sort,setSort] = useState<ForwardSort>(null)
  const [exportError,setExportError] = useState('')
  const list = useRef<HTMLDivElement>(null)
  useEffect(()=>{
    list.current?.scrollTo(0,0)
    setExportError('')
  },[filters,sort])
  const {statuses,refresh} = runtime
  const load = useCallback(async()=>{
    setLoadError('')
    try { setRules(await api.invoke('list_forwards',undefined)) }
    catch (e) { setRules(undefined); setLoadError(String(e)) }
    await refresh()
  },[api,refresh])
  useEffect(()=>{ void load() },[load])

  const health = useMemo(()=>forwardHealth(rules,statuses,profile.id),[rules,statuses,profile.id])
  const snapshot = runtime.error ? undefined : statuses
  const matches = useMemo(()=>filterForwardHealth(health,snapshot,filters,sort),[health,snapshot,filters,sort])
  function change(next?:Action) {
    if (busy) return
    warn(''); setAction(next)
  }
  function back() { change() }
  async function perform(operation:()=>Promise<void>) {
    if (busy) return
    setBusy(true); warn('')
    try {
      await operation()
      setAction(undefined)
      await refresh()
    } catch (e) { warn(String(e)) }
    finally { setBusy(false) }
  }
  function start(rule:ForwardRule, profiles:Profile[], secrets:Record<string,string>) {
    setAction(undefined)
    void perform(()=>api.invoke('start_forward',{rule,profiles,secrets}))
  }
  function login(rule:ForwardRule) {
    try {
      const profiles = routeFor(profile,index)
      requirePins(api,profiles,rule.id)
      if (api.preview) { start(rule,profiles,{}); return }
      change({kind:'login',rule,profiles})
    } catch (e) { warn(String(e)) }
  }
  if (action?.kind === 'login') {
    const {profiles,rule} = action
    return <Login profiles={profiles} actual={profile.fingerprint!} forwardName={rule.name} close={back}
      start={({secrets})=>start(rule,profiles,secrets)}/>
  }
  if (action?.kind === 'edit') {
    const {rule} = action
    const update = (next:ForwardRule) => setAction({kind:'edit',rule:next})
    const switchType = (type:string) => {
      const {id,profileId,name,localHost,localPort} = rule
      warn('')
      // A local listener becomes a local service in -R. Require a fresh choice
      // of ports when changing direction and discard fields from the old type.
      const base = {id,profileId,name,...(type === 'remote' || rule.type === 'remote'
        ? {localHost:'127.0.0.1',localPort:0} : {localHost,localPort})}
      if (type === 'remote') return update({...base,type,remotePort:0})
      update(type === 'dynamic' ? {...base,type} : {...base,type:'local',targetHost:'127.0.0.1',targetPort:0})
    }
    const save = () => perform(async()=>{
      const name = rule.name.trim()
      const draft = rule.type === 'local' ? {...rule,name,targetHost:rule.targetHost.trim()} : {...rule,name}
      validateForward(draft,rules ?? [])
      const saved = await api.invoke('save_forward',{rule:draft})
      setRules(rows=>[saved,...(rows ?? []).filter(r=>r.id!==saved.id)])
    })
    const remote = rule.type === 'remote'
    const hostLabel = remote ? '本机目标主机' : '本地监听地址'
    const portLabel = remote ? '本机目标端口' : '本地端口'
    const example = remote ? '例如 本机预览服务' : rule.type === 'dynamic' ? '例如 开发代理' : '例如 本地数据库'
    return <Modal title={rule.id ? '编辑转发规则' : '新增转发规则'} close={back}>
      <form noValidate autoComplete="off" onSubmit={e=>{e.preventDefault(); void save()}}>
        <p>所属连接 · {profile.name}（{address(profile)}）</p>
        <label>转发类型<select aria-label="转发类型" value={rule.type} onChange={e=>switchType(e.target.value)}>
          <option value="local">本地转发</option>
          <option value="dynamic">动态转发 SOCKS5</option>
          <option value="remote">远程转发</option>
        </select></label>
        <label>规则名称<input autoFocus value={rule.name} placeholder={example}
          onChange={e=>update({...rule,name:e.target.value})}/></label>
        {remote && <div className="fields remote-fields">
          <label>服务器监听地址<input readOnly aria-label="服务器监听地址" value="127.0.0.1"/></label>
          <label>服务器监听端口<input type="number" aria-label="服务器监听端口" min={1} max={65535}
            placeholder="18080" value={rule.remotePort || ''} onChange={e=>update({...rule,remotePort:Number(e.target.value)})}/></label>
        </div>}
        <div className={remote ? 'fields remote-fields' : 'fields'}>
          <label>{hostLabel}<select aria-label={hostLabel} value={rule.localHost} onChange={e=>update({...rule,localHost:e.target.value})}>
            {loopbackHosts.map(host=><option key={host}>{host}</option>)}
          </select></label>
          <label>{portLabel}<input type="number" aria-label={portLabel} min={1} max={65535} value={rule.localPort || ''}
            placeholder={remote ? '8080' : '15432'} onChange={e=>update({...rule,localPort:Number(e.target.value)})}/></label>
        </div>
        {remote ? <p className="jump-hint">
          仅请求服务器监听 127.0.0.1。服务器上的其他进程也能访问本机服务，请确认服务器策略不会对外开放端口。
          本机目标仅限回环，禁止转到局域网其他主机。localhost 固定使用 127.0.0.1。
        </p> : <p className="jump-hint">仅监听本机回环地址，localhost 固定使用 127.0.0.1。</p>}
        {rule.type === 'dynamic' && <p className="jump-hint">
          无认证 SOCKS5 代理，仅支持 TCP CONNECT。本机其他进程也能使用此端口。
          请在客户端启用代理端 DNS 解析，让最后一台 SSH 主机解析域名。
        </p>}
        {rule.type === 'local' && <>
          <div className="fields">
            <label>目标主机<input value={rule.targetHost} placeholder="主机名或 IP 地址"
              onChange={e=>update({...rule,targetHost:e.target.value})}/></label>
            <label>目标端口<input type="number" min={1} max={65535} value={rule.targetPort || ''}
              placeholder="5432" onChange={e=>update({...rule,targetPort:Number(e.target.value)})}/></label>
          </div>
          <p>目标由最后一台 SSH 主机访问。填写 127.0.0.1 表示该主机自身。</p>
        </>}
        {error && <div role="alert" className="warning">{error}</div>}
        <footer><button type="button" disabled={busy} onClick={back}>取消</button>
          <button className="primary" disabled={busy}>保存规则</button></footer>
      </form>
    </Modal>
  }
  if (action?.kind === 'delete') {
    const {rule} = action
    return <Modal title="删除转发规则" close={back}>
      <p>确定删除{typeLabel(rule)}规则「{ruleName(rule)}」？此操作无法撤销。</p><code>{mapping(rule)}</code>
      {error && <div role="alert" className="warning">{error}</div>}
      <footer><button disabled={busy} onClick={back}>取消</button>
        <button className="remove" disabled={busy} onClick={()=>void perform(async()=>{
          await api.invoke('delete_forward',{id:rule.id})
          setRules(rows=>rows?.filter(r=>r.id!==rule.id))
        })}>确认删除</button></footer>
    </Modal>
  }
  const {query,type,phase,risk} = filters
  const {counts} = health
  function download() {
    if (!matches.length) return
    setExportError('')
    try { downloadForwards(matches) }
    catch { setExportError('无法导出转发规则，请检查规则数据和窗口下载设置。') }
  }
  return <Modal title="端口转发" close={close} className="forward-panel">
    <div className="forward-tools">
      <div><strong>{profile.name}</strong><small>{address(profile)}</small></div>
      <Button icon="refresh" label="刷新转发规则" disabled={busy} onClick={()=>void load()}/>
      <button className="primary" disabled={!rules || busy} onClick={()=>change({kind:'edit',rule:{
        id:'', profileId:profile.id, name:'', type:'local', localHost:'127.0.0.1', localPort:0, targetHost:'127.0.0.1', targetPort:0,
      }})}><Icon name="plus"/>新增规则</button>
    </div>
    <p>{api.preview ? '演示模式 · 仅模拟启停，不会监听端口或连接主机。' :
      '独立 SSH 连接 · 关闭面板或断开终端后转发仍运行。停止转发将断开所有活动连接。'}</p>
    <div className="snippet-tools audit-tools" style={{flexWrap:'wrap',gap:8,margin:0}}>
      <div className="search" style={{flexBasis:174}}><Icon name="search"/>
        <input type="search" aria-label="搜索转发规则" placeholder="搜索规则名、地址或端口"
          autoComplete="off" spellCheck={false} value={query} onChange={e=>setFilters({...filters,query:e.target.value})}/>
      </div>
      <div className="snippet-tools" style={{flex:'1 1 350px',minWidth:0,flexWrap:'wrap',gap:8}}>
        <select aria-label="筛选转发类型" style={{flexGrow:1}} value={type}
          onChange={e=>setFilters({...filters,type:e.target.value as ForwardFilters['type']})}>
          <option value="all">全部类型</option>
          <option value="local">本地转发 (-L)</option>
          <option value="remote">远程转发 (-R)</option>
          <option value="dynamic">动态转发 (-D)</option>
        </select>
        <select aria-label="筛选运行状态" style={{flexGrow:1,width:100}} value={phase}
          onChange={e=>setFilters({...filters,phase:e.target.value as ForwardFilters['phase']})}>
          <option value="all">全部状态</option>
          <option value="running">运行中</option>
          <option value="stopped">已停止</option>
          <option value="starting">启动中</option>
          <option value="error">出错</option>
        </select>
        <select aria-label="筛选转发风险" style={{flexGrow:1,width:100}} value={risk}
          onChange={e=>setFilters({...filters,risk:e.target.value as ForwardRiskFilter})}>
          {Object.entries(forwardRiskLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select>
      </div>
    </div>
    <small role="status" style={{display:'flex',flexWrap:'wrap',gap:'2px 12px',marginTop:8}}
      title="按当前连接的完整规则统计，仅检查配置，不代表实际监听范围或目标可达性">
      <span>显示 {matches.length} / 共 {counts.all} 条</span>
      <strong>全部规则风险</strong>
      <span>冲突 {counts.conflict}</span><span>异常 {counts.invalid}</span>
      <span>需注意 {counts.attention}</span><span>仅回环 {counts.loopback}</span>
    </small>
    <div className="process-tools" style={{marginInline:0}}>
      <div role="group" aria-label="转发规则排序" style={{flexWrap:'wrap',maxWidth:'100%'}}>
        <small>排序</small>
        <button type="button" aria-pressed={!sort} disabled={!matches.length} title="恢复规则原顺序"
          onClick={()=>setSort(null)}>默认</button>
        {sortColumns.map(({column,label,hint})=>{
          const active = sort?.column===column
          const next = nextForwardSort(sort,column)
          return <button type="button" key={column} aria-pressed={active} disabled={!matches.length}
            aria-label={label+(active ? (sort.descending?'，当前降序':'，当前升序') : '')}
            title={'按'+label+(next.descending?'降序':'升序')+'排列。'+hint}
            onClick={()=>setSort(next)}>{label}{active && (sort.descending?' ↓':' ↑')}</button>
        })}
      </div>
      <div style={{flexWrap:'wrap'}}>
        {(query || type!=='all' || phase!=='all' || risk!=='all') &&
          <button onClick={()=>setFilters(allForwardFilters)}>清除筛选</button>}
        <button disabled={!matches.length} onClick={download} title="按列表顺序导出当前筛选结果，明文包含规则名、地址和端口，请妥善保管">
          <Icon name="download"/>导出 JSON</button>
      </div>
    </div>
    {(loadError || runtime.error || error) && <div className="warning" role="alert">{loadError || runtime.error || error}</div>}
    {exportError && <div className="warning" role="alert">{exportError}</div>}
    {!counts.all && !rules && !loadError && <div className="hint">正在读取转发规则…</div>}
    {!counts.all && rules && <div className="hint">暂无转发规则，点击「新增规则」选择转发类型和端口。</div>}
    {counts.all>0 && !matches.length && <div className="hint">{runtime.error && phase!=='all'
      ? '状态暂不可用，请清除状态筛选或稍后再试。' : '没有符合筛选条件的转发规则。'}</div>}
    <div className="forward-list" ref={list} style={{minHeight:matches.length ? 80 : 0}}>
      {matches.map(rule=>{
        const {level,reason} = health.byId.get(rule.id)!
        const name = ruleName(rule)
        const color = level==='loopback' ? 'success' : level==='attention' ? 'forward-opening' : 'forward-error'
        const status = statuses.get(rule.id)
        const active = forwarding(status)
        const disabled = busy || !rules || active || !!runtime.error
        return <div className="forward-row" key={rule.id}>
          <div><strong>{name}</strong> <span className="tag">{typeLabel(rule)}</span>
            <span className={'tag '+color}>{forwardRiskLabels[level]}</span>
            <code>{mapping(rule)}</code>
            {reason && <small className={color}>{reason}</small>}
            {rule.type === 'remote' && <small>仅请求服务器回环监听，服务器上的其他进程也可访问本机服务。</small>}
            <div role="status">{!runtime.error ? <Status status={status}/> : <small>状态暂不可用</small>}</div>
          </div>
          <button className={active ? 'remove' : 'forward-start'} disabled={busy || (!active && disabled)}
            onClick={()=>active ? void perform(()=>api.invoke('stop_forward',{id:rule.id})) : login(rule)}>
            {active ? '停止' : '启动'}</button>
          <Button icon="edit" label={'编辑规则 '+name} disabled={disabled} onClick={()=>change({kind:'edit',rule})}/>
          <Button icon="trash" label={'删除规则 '+name} disabled={disabled} danger onClick={()=>change({kind:'delete',rule})}/>
        </div>
      })}
    </div>
  </Modal>
}
