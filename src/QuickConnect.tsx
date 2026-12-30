import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { address, type Profile } from './api'
import { Button, Icon } from './Icon'
import { groupLabel, quickMatches, relativeTime } from './connectionList'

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
  const [selected,select] = useState(servers[0]?.id)
  const [now,tick] = useState(Date.now)
  const rows = useMemo(()=>quickMatches(servers,query),[servers,query])
  const current = Math.max(0,rows.findIndex(p=>p.id===selected))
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

  function choose(p:Profile) {
    dialog.current?.close()
    close()
    connect(p)
  }

  return <dialog ref={dialog} className="quick-connect" aria-label="快速连接"
    onCancel={e=>{e.preventDefault();close()}}>
    <header>
      <h2>快速连接</h2><span className="count" aria-live="polite">{rows.length} 条</span>
      <span className="grow"/><Button label="关闭快速连接" icon="close" onClick={close}/>
    </header>
    <div className="quick-query">
      <Icon name="search" size={18}/>
      <input ref={input} role="combobox" aria-label="搜索全部连接" autoComplete="off" spellCheck={false}
        aria-controls="quick-list" aria-expanded="true" aria-autocomplete="list"
        aria-activedescendant={active ? 'quick-row-'+current : undefined}
        placeholder="搜索名称、地址、用户名、分组或标签" value={query}
        onChange={e=>{search(e.target.value);select('')}}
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
    {!active && <p role="status">{servers.length?'没有匹配的连接':'尚未添加连接，请先新建连接'}</p>}
    <footer><kbd>↑</kbd><kbd>↓</kbd>选择<kbd>Enter</kbd>{active && openIds.has(active.id)?'切换标签':'连接'}<kbd>Esc</kbd>关闭</footer>
  </dialog>
}
