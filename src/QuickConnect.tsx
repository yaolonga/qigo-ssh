import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { address, type Profile } from './api'
import { Button, Icon } from './Icon'
import { groupLabel, relativeTime } from './connectionList'
import { quickConnectSummary } from './quickConnectSummary'
import { filterQuickConnect, quickConnectScopes, type QuickConnectScope } from './quickConnectFilter'
import { nextSort, quickConnectColumns, sortQuickConnect, type QuickConnectColumn, type QuickConnectSort } from './quickConnectSort'

const columns = Object.keys(quickConnectColumns) as QuickConnectColumn[]

type Props = {
  servers:Profile[]
  openIds:Set<string>
  close:()=>void
  connect:(profile:Profile)=>void
}

export function QuickConnect({servers,openIds,close,connect}:Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [query,search] = useState('')
  const [group,setGroup] = useState('')
  const [scope,setScope] = useState<QuickConnectScope>('all')
  const [sort,setSort] = useState<QuickConnectSort>(null)
  const [selected,select] = useState<string | undefined>(servers[0]?.id)
  const [now,tick] = useState(Date.now)
  const summary = useMemo(()=>quickConnectSummary(servers,openIds),[servers,openIds])
  const filtered = useMemo(()=>filterQuickConnect(servers,openIds,scope,query,group),[servers,openIds,scope,query,group])
  const rows = useMemo(()=>sortQuickConnect(filtered,sort),[filtered,sort])
  const current = selected===undefined ? 0 : Math.max(0,rows.findIndex(p=>p.id===selected))
  const active = rows[current]

  useLayoutEffect(()=>{
    const panel = dialog.current!
    panel.showModal()
    input.current?.focus()
    // Closing the native modal restores the previous focus, including xterm
    // or the search field that was active before the shortcut.
    return ()=>panel.close()
  },[])
  useEffect(()=>{
    const timer = window.setInterval(()=>tick(Date.now()),30000)
    return ()=>clearInterval(timer)
  },[])
  useLayoutEffect(()=>{
    dialog.current?.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'})
  },[current,rows])

  function focusFirst() {
    select(undefined)
    input.current?.focus()
  }

  function changeGroup(value:string) {
    setGroup(value)
    focusFirst()
  }

  function changeScope(value:QuickConnectScope) {
    setScope(value)
    focusFirst()
  }

  function changeSort(value:QuickConnectSort) {
    setSort(value)
    focusFirst()
  }

  function choose(p:Profile) {
    dialog.current?.close()
    close()
    connect(p)
  }

  return <dialog ref={dialog} className="quick-connect" aria-label="快速连接"
    onCancel={e=>{e.preventDefault();close()}}>
    <header>
      <h2>快速连接</h2><span className="count" aria-live="polite">匹配 {rows.length} 条</span>
      <span className="grow"/><Button label="关闭快速连接" icon="close" onClick={close}/>
    </header>
    <div className="container-summary" role="group" aria-label="全部连接汇总" style={{margin:'0 3px 10px'}}>
      <span>连接总数 {summary.total}</span>
      <span>收藏 {summary.favorites}</span>
      <span>已打开 {summary.opened}</span>
      <span>分组 {summary.groups.length}</span>
      <span title="有最近使用记录的连接，不限时间">最近使用过 {summary.used}</span>
    </div>
    <div className="fields" style={{flexWrap:'wrap',gap:8,margin:'0 3px 10px'}}>
      <div className="quick-query" style={{flex:'1 1 100%',minWidth:0,margin:0}}>
        <Icon name="search" size={18}/>
        <input ref={input} role="combobox" autoComplete="off" spellCheck={false}
          aria-label={scope!=='all'?'搜索当前筛选范围内的连接':group?'搜索所选分组的连接':'搜索全部连接'}
          aria-controls="quick-list" aria-expanded="true" aria-autocomplete="list"
          aria-activedescendant={active ? 'quick-row-'+current : undefined}
          placeholder="搜索名称、地址、用户名、分组或标签" value={query}
          onChange={e=>{search(e.target.value);select(undefined)}}
          onKeyDown={e=>{
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode===229) return
            if (e.key==='Enter') {
              e.preventDefault()
              if (active && !e.repeat) choose(active)
            } else if (e.key==='ArrowUp' || e.key==='ArrowDown') {
              e.preventDefault()
              if (active) select(rows[(current+(e.key==='ArrowUp'?-1:1)+rows.length)%rows.length].id)
            }
          }}/>
      </div>
      <select aria-label="筛选快速连接分组" value={group} onChange={e=>changeGroup(e.target.value)}
        title={group ? summary.groups.find(g=>g.value===group)?.label : '全部分组'}
        style={{flex:'1 1 96px',minWidth:0,margin:0}}>
        <option value="">全部分组</option>
        {summary.groups.map(g=><option key={g.value} value={g.value}>{g.label}</option>)}
      </select>
      <select aria-label="筛选快速连接范围" value={scope} onChange={e=>changeScope(e.target.value as QuickConnectScope)}
        title="各范围按全部已保存连接计数，最近使用过不限时间"
        style={{flex:'1 1 150px',minWidth:0,margin:0}}>
        {quickConnectScopes(summary).map(s=><option key={s.value} value={s.value}>{s.label} {s.count}</option>)}
      </select>
      <div className="range" role="group" aria-label="快速连接排序" style={{flex:'0 0 140px',margin:0}}>
        <button type="button" aria-pressed={sort===null} disabled={!rows.length}
          title="恢复默认排序，收藏优先，再按最近使用时间和名称排列" onClick={()=>changeSort(null)}>默认</button>
        {columns.map(column=>{
          const label = quickConnectColumns[column]
          const pressed = sort?.column===column
          const next = nextSort(sort,column)
          return <button type="button" key={column} data-sort={column} aria-pressed={pressed} disabled={!rows.length}
            aria-label={label+(pressed ? (sort.descending?'降序':'升序') : '')}
            title={'按'+label+(next.descending?'降序':'升序')+'排列'+(column==='group'?'，空分组始终排最后':'')}
            onClick={()=>changeSort(next)}>{label}{pressed && (sort.descending?' ↓':' ↑')}</button>
        })}
      </div>
    </div>
    <div className="quick-list" id="quick-list" role="listbox" aria-label="已保存连接">
      {rows.map((p,i)=>{
        const labels = [groupLabel(p.group),...(p.tags ?? [])].join(' · ')
        const title = address(p)
        return <button key={p.id} role="option" tabIndex={-1} aria-selected={i===current} id={'quick-row-'+i}
          onMouseDown={e=>e.preventDefault()} onClick={()=>choose(p)}>
          <span className={p.favorite?'starred':'unstarred'} aria-label={p.favorite?'已收藏':'未收藏'}><Icon name="star" size={17}/></span>
          <span className="quick-host">
            <strong title={p.name}>{p.name}</strong>
            <small title={title}>{title}</small>
          </span>
          <span className="quick-labels" title={labels}>{labels}</span>
          <span className="quick-status">
            <span>{openIds.has(p.id)?'切换标签':'连接'}</span>
            <small title={p.lastUsedAt==null ? '' : new Date(p.lastUsedAt).toLocaleString('zh-CN')}>{relativeTime(p.lastUsedAt,now)}</small>
          </span>
        </button>
      })}
    </div>
    {!active && <p>
      <span role="status">{servers.length?'没有匹配的连接':'尚未添加连接，请先新建连接'}</span>
      {(group || scope!=='all') && <br/>}
      {group && <button type="button" className="reset-filters" onClick={()=>changeGroup('')}>清除分组筛选</button>}
      {scope!=='all' && <button type="button" className="reset-filters" onClick={()=>changeScope('all')}>清除范围筛选</button>}
    </p>}
    <footer style={{flexWrap:'wrap'}}><kbd>↑</kbd><kbd>↓</kbd>选择<kbd>Enter</kbd>{active && openIds.has(active.id)?'切换标签':'连接'}<kbd>Esc</kbd>关闭</footer>
  </dialog>
}
