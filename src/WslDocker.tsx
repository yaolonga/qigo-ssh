import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { Backend, WslDistro, WslContainer } from './api'
import { Modal } from './Dialogs'
import { Button, Icon } from './Icon'
import { containerFilters, type ContainerFilter } from './containerList'
import { containerState, distroState, logText, selectedDistro } from './wslDocker'
import { filterWslContainers, filterWslDistros } from './wslDockerFilter'
import {
  nextWslContainerSort, sortWslContainers, wslContainerColumns, type WslContainerColumn, type WslContainerSort,
} from './wslDockerSort'
import {
  distroStates, dockerIssues, dockerStates, filterDistroState, filterDockerState,
  summarizeWslContainers, summarizeWslDistros, type DistroSelection, type DockerSelection,
} from './wslDockerSummary'

const filters = Object.keys(containerFilters) as ContainerFilter[]
const columns = Object.keys(wslContainerColumns) as WslContainerColumn[]
const column:CSSProperties = {display:'flex',flexDirection:'column',minWidth:0,minHeight:0,gap:9}
const tools:CSSProperties = {flexWrap:'wrap',gap:6,minHeight:30}
const scroll:CSSProperties = {overflow:'auto',minHeight:0,overflowWrap:'anywhere'}
const message = (e:unknown) => e instanceof Error ? e.message : String(e)
const dockerLabel = (state:string) => state==='unknown' ? '未知' : containerState(state)
const dockerIssueLabels = dockerIssues.map(dockerLabel).join('、')

type StateCount<K> = {key:K; label:string; count:number}

function StateSummary<K extends string>({name,percent,states,issue,value,choose}:{
  name:string; percent:number; states:StateCount<K>[]; issue:StateCount<K>
  value:K|'all'; choose:(key:K|'all')=>void
}) {
  const gridTemplateColumns = states.length===2 ? 'repeat(2,minmax(0,1fr))' : 'repeat(4,minmax(0,1fr))'
  const button = ({key,label,count}:StateCount<K>)=>{
    const active = value===key
    const problem = key===issue.key
    const text = problem ? '异常 '+count+'（'+label+'）' : label+' '+count
    return <button type="button" key={key} aria-pressed={active} aria-label={name+'汇总，'+text}
      title={active ? '取消此条件，保留其他筛选' : '计数取完整快照。点击后与其他筛选取交集'}
      style={{padding:'3px 4px',whiteSpace:'normal',color:problem && count>0 && !active?'var(--amber)':undefined}}
      onClick={()=>choose(active?'all':key)}>{text}</button>
  }
  return <div className="container-counts" role="group" aria-label={name+'完整快照汇总'}
    style={{gridAutoFlow:'row',gridTemplateColumns,padding:0,fontSize:12,lineHeight:1.35,fontVariantNumeric:'tabular-nums'}}>
    <div className="container-summary" style={{gridColumn:'1 / -1',margin:0,alignItems:'center'}} title="按完整快照统计">
      <span>运行中占比 <strong style={{color:'var(--teal)'}}>{percent}%</strong></span>
      {button(issue)}
    </div>
    {states.map(button)}
  </div>
}

function useRead<T>(load:()=>Promise<T>, auto=true) {
  const [attempt,setAttempt] = useState(auto ? 1 : 0)
  const [result,set] = useState<{data?:T; error?:string}>({})
  useEffect(()=>{
    if (!attempt) return
    let active = true
    load().then(data=>{ if (active) set({data}) },e=>{ if (active) set({error:message(e)}) })
    return ()=>{ active = false }
  },[attempt,load])
  return {...result, busy:!!attempt && !result.error && result.data===undefined,
    refresh:()=>{ set({}); setAttempt(n=>n+1) }}
}

export function WslDocker({api,close}:{api:Backend; close:()=>void}) {
  const {data, busy, error, refresh} = useRead(useCallback(()=>api.invoke('list_wsl_distros',undefined),[api]))
  const [name,select] = useState('')
  const [query,search] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const [selection,setSelection] = useState<DistroSelection>('all')
  const summary = useMemo(()=>summarizeWslDistros(data ?? []),[data])
  const matches = filterDistroState(filterWslDistros(data ?? [],query).matches,selection)
  // Filtering must never switch the Docker target or start a new read.
  const current = selectedDistro(data ?? [],name)

  return <Modal title="本机 WSL 与 Docker" className="transfer-panel" close={close}>
    <div className="fields snippet-tools" style={{...tools,flexShrink:0,marginBlock:10}}>
      {current && <div className="search" style={{flex:'1 1 145px',maxWidth:200,height:30}}>
        <Icon name="search"/>
        <input ref={input} type="search" aria-label="筛选 WSL 发行版" placeholder="发行版名称"
          autoComplete="off" spellCheck={false} value={query} onChange={e=>search(e.target.value)}/>
        {query && <Button icon="close" label="清除发行版筛选" onClick={()=>search('')}/>}
      </div>}
      <span className="read-only"><Icon name="shield" size={14}/>Docker 只读</span>
      <small>{api.preview ? '演示数据，不启动本机进程' : '仅访问所选发行版的本地 Docker 套接字'}</small>
      <span className="grow"/>
      <button onClick={refresh} disabled={busy}><Icon name="refresh"/>刷新发行版</button>
    </div>
    {busy && <div className="hint" role="status">正在读取本机 WSL 发行版…</div>}
    {error && <div className="warning" role="alert">{error}</div>}
    {data && !current && <p className="hint" role="status">本机尚无 WSL 发行版。请在 Windows 中安装 Linux 发行版，完成首次启动后刷新。</p>}
    {data && current && <div style={{...scroll,display:'flex',flexWrap:'wrap',gap:16,borderTop:'1px solid var(--line)',paddingTop:10}}>
      <section aria-label="WSL 发行版" style={{...column,flex:'1 1 170px',maxHeight:'min(460px, 64vh)'}}>
        <h3 style={{minHeight:30}}>发行版<span className="count" role="status">{matches.length} / {summary.total}</span></h3>
        <StateSummary<DistroSelection> name="发行版" percent={summary.runningPercent} value={selection} choose={setSelection}
          issue={{key:'unknown',label:distroStates.unknown,count:summary.issues.length}}
          states={(['running','stopped'] as const).map(key=>({key,label:distroStates[key],count:summary.counts[key]}))}/>
        <div style={scroll} key={selection+':'+query}>
          {!matches.length && <div className="hint"><span role="status">没有匹配的发行版</span>
            <button className="reset-filters" aria-label="清除发行版全部筛选"
              onClick={()=>{ search(''); setSelection('all'); input.current?.focus() }}>清除筛选</button>
          </div>}
          {matches.map(row=>{
            const selected = row.name===current.name
            const state = distroState(row.state)
            return <button key={row.name} className="snippet-row" aria-pressed={selected}
              style={{width:'100%',padding:'9px 11px',textAlign:'left',whiteSpace:'normal',display:'block',
                background:selected?'var(--selected)':undefined,borderColor:selected?'var(--focus)':undefined}}
              onClick={()=>select(row.name)}>
              <span className="fields" style={{...tools,minHeight:0}}>
                <strong style={{color:selected?'var(--teal)':'var(--bright)'}}>{row.name}</strong>
                {row.isDefault && <span className="tag">默认</span>}
              </span>
              <small style={{marginTop:3}}>WSL {row.version} · {state==='unknown' && row.state.trim() ? row.state : distroStates[state]}</small>
            </button>
          })}
        </div>
      </section>
      <DistroPanel key={current.name} api={api} distro={current}/>
    </div>}
  </Modal>
}

function DistroPanel({api,distro}:{api:Backend; distro:WslDistro}) {
  const {name} = distro
  const {data,busy,error,refresh} = useRead(useCallback(()=>
    api.invoke('list_wsl_containers',{distro:name}),[api,name]),distroState(distro.state)==='running')
  const [query,search] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const [filter,select] = useState<ContainerFilter>('all')
  const [selection,setSelection] = useState<DockerSelection>('all')
  const [sort,order] = useState<WslContainerSort>(null)
  const [view,show] = useState<WslContainer>()
  const [opening,wait] = useState(false)
  const [notice,announce] = useState('')
  const list = useRef<HTMLUListElement>(null)
  const summary = useMemo(()=>summarizeWslContainers(data ?? []),[data])
  const {counts,matches:filtered} = useMemo(()=>filterWslContainers(data ?? [],query,filter),[data,query,filter])
  const narrowed = useMemo(()=>filterDockerState(filtered,selection),[filtered,selection])
  const matches = useMemo(()=>sortWslContainers(narrowed,sort),[narrowed,sort])
  useLayoutEffect(()=>{ list.current?.scrollTo(0,0) },[sort])

  async function terminal() {
    wait(true)
    announce('')
    try {
      await api.invoke('open_wsl_terminal',{distro:name})
      announce(api.preview ? '演示模式不会打开本机终端。' : '已请求打开独立的 WSL 终端。')
    } catch (e) { announce(message(e)) }
    finally { wait(false) }
  }

  return <section aria-label="WSL 内的 Docker" style={{...column,flex:'3 1 340px',height:'min(460px, 64vh)'}}>
    <div className="fields" style={tools}>
      <h3 style={{flex:'1 1 182px',minWidth:0,whiteSpace:'nowrap'}}><Icon name="box"/>Docker 容器
        {data && <span className="count" role="status">{matches.length} / {counts.all}</span>}
        <small title={name} style={{overflow:'hidden',textOverflow:'ellipsis'}}>{name}</small>
      </h3>
      <button onClick={terminal} disabled={opening} title={'打开 '+name+' 的独立终端'} style={{background:'var(--chip)'}}>
        <Icon name="term"/>进入终端
      </button>
    </div>
    {notice && <small role="status">{notice}</small>}
    {view ? <Logs api={api} distro={name} row={view} back={()=>show(undefined)}/> : <>
      {busy && <div role="status" className="hint">正在读取容器…</div>}
      {!busy && !data && <div style={scroll}>
        {error ? <div role="alert" className="warning">{error}</div> :
          <p className="hint">发行版已停止或状态未知。读取容器或进入终端可能启动「{name}」。</p>}
        <button className="primary" onClick={refresh}><Icon name="refresh"/>{error?'重试读取容器':'读取容器'}</button>
      </div>}
      {data && <>
        <StateSummary<DockerSelection> name="容器" percent={summary.runningPercent} value={selection} choose={setSelection}
          issue={{key:'issues',label:dockerIssueLabels,count:summary.issues.length}}
          states={dockerStates.map(key=>({key,label:dockerLabel(key),count:summary.counts[key]}))}/>
        <div className="snippet-tools">
          <div className="search" style={{flexBasis:86,paddingInline:6,gap:4}}>
            {!query && <Icon name="search"/>}
            <input ref={input} type="search" aria-label="筛选 WSL 容器" placeholder="筛选容器" title="名称、镜像、状态、端口或 ID"
              autoComplete="off" spellCheck={false} value={query} onChange={e=>search(e.target.value)}/>
            {query && <Button icon="close" label="清除容器关键词" onClick={()=>search('')}/>}
          </div>
          <div className="range" role="group" aria-label="WSL 容器排序" style={{margin:0,flex:'0 0 146px'}}>
            <button type="button" aria-pressed={!sort} disabled={!matches.length} style={{flex:'1 0 auto'}}
              title="恢复默认排序，运行中优先，组内按名称升序" onClick={()=>order(null)}>默认</button>
            {columns.map(column=>{
              const label = wslContainerColumns[column]
              const active = sort?.column===column
              const next = nextWslContainerSort(sort,column)
              const hint = column==='state' ? '，升序从运行中到已失效，未知状态始终在后' : ''
              return <button type="button" key={column} data-sort={column} aria-pressed={active}
                style={{flex:'1 0 auto'}} disabled={!matches.length}
                aria-label={label+(active ? (sort.descending?'降序':'升序') : '')}
                title={'按'+label+(next.descending?'降序':'升序')+'排列'+hint}
                onClick={()=>order(next)}>{label}{active && (sort.descending?' ↓':' ↑')}</button>
            })}
          </div>
          <div className="fields" style={{minWidth:0,gap:5}}>
            <div className="container-counts" role="group" aria-label="筛选 WSL 容器状态"
              style={{display:'flex',flexWrap:'wrap',padding:0}}>
              {filters.map(key=><button key={key} aria-pressed={filter===key} onClick={()=>select(key)}
                style={{flex:'1 0 auto',fontSize:12,lineHeight:1.2,padding:'2px'}}>
                {containerFilters[key]} <span style={{display:'block'}}>{counts[key]}</span>
              </button>)}
            </div>
            <Button icon="refresh" label="刷新容器" onClick={refresh}/>
          </div>
        </div>
        {!matches.length && <div className="hint"><span role="status">{counts.all?'没有匹配的容器':'此发行版暂无容器'}</span>
          {!!counts.all && <button className="reset-filters" aria-label="清除容器全部筛选"
            onClick={()=>{ search(''); select('all'); setSelection('all'); input.current?.focus() }}>清除筛选</button>}
        </div>}
        {!!matches.length && <ul className="container-list" ref={list} key={selection+':'+filter+':'+query} aria-label="本机容器列表" style={{minHeight:0}}>
          {matches.map(row=><li className="container-row" key={row.id}>
            <div style={{alignItems:'center'}}>
              <strong>{row.name}</strong>
              <button aria-label={'查看 '+row.name+' 日志'} onClick={()=>show(row)} style={{flexShrink:0,color:'var(--teal)'}}>
                <Icon name="file" size={14}/>日志
              </button>
            </div>
            <dl>
              <dt>镜像</dt><dd>{row.image}</dd>
              <dt>状态</dt><dd className={row.state==='running'?'running':'other'}>{row.state.trim() ? containerState(row.state) : '未知'} · {row.status}</dd>
              <dt>端口</dt><dd>{row.ports || '—'}</dd>
            </dl>
          </li>)}
        </ul>}
      </>}
    </>}
  </section>
}

function Logs({api,distro,row,back}:{api:Backend; distro:string; row:WslContainer; back:()=>void}) {
  const {data,busy,error,refresh} = useRead(useCallback(()=>
    api.invoke('read_wsl_logs',{distro,containerId:row.id}),[api,distro,row.id]))

  return <>
    <div className="fields" style={tools}>
      <button onClick={back} autoFocus>返回容器</button>
      <small style={{flex:'1 1 115px',overflow:'hidden',whiteSpace:'nowrap',textOverflow:'ellipsis'}} title={row.name}>
        {row.name} · 最近 100 行
      </small>
      <Button icon="refresh" label="刷新日志" disabled={busy} onClick={refresh}/>
    </div>
    {busy && <div className="hint" role="status">正在读取日志…</div>}
    {error && <div role="alert" className="warning">{error}</div>}
    {data && <small>日志可能含敏感信息，请谨慎分享。</small>}
    {data && <div role="region" aria-label="容器日志" tabIndex={0}
      style={{...scroll,userSelect:'text',background:'var(--input)',borderRadius:7,padding:12,flex:1}}>
      {!data.stdout && !data.stderr && <div className="hint" role="status">此容器暂无日志</div>}
      {(['stdout','stderr'] as const).map(stream=>data[stream] && <div key={stream}>
        <small style={{color:stream==='stderr'?'var(--amber)':'var(--teal)'}}>{stream}</small>
        <pre style={{whiteSpace:'pre-wrap',font:'12px/1.6 var(--mono)',margin:'4px 0 10px'}}>{logText(data[stream])}</pre>
      </div>)}
    </div>}
  </>
}
