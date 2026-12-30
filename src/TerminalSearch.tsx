import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Terminal } from '@xterm/xterm'
import { Button } from './Icon'
import { findMatches, stepMatch, visibleMatches } from './findMatches'
import { editSearch, historyDirection, navigateHistory, recordSearch, type SearchHistory } from './searchHistory'
import { matchOrdinal, searchSummary } from './searchSummary'

type Props = { getTerminal:()=>Terminal|undefined; blocked:boolean }

// The toolbar mounts a fresh instance when the active session changes.
export function TerminalSearch({getTerminal,blocked}:Props) {
  const [term,show] = useState<Terminal>()
  const [search,setSearch] = useState<SearchHistory>({entries:[],query:''})
  const input = useRef<HTMLInputElement>(null)
  function open() {
    if (!term) show(getTerminal())
    else {
      setSearch(recordSearch(search))
      input.current?.focus()
      input.current?.select()
    }
  }
  function close() {
    setSearch({...recordSearch(search),query:''})
    show(undefined)
    term?.focus()
  }
  useEffect(()=>{
    // Capture before xterm encodes Ctrl+F or Escape as shell input.
    function key(e:KeyboardEvent) {
      if (blocked || e.isComposing || e.defaultPrevented || e.keyCode===229) return
      const target = e.target
      if (target instanceof HTMLElement && target.closest('input,textarea,select,[contenteditable]') &&
          !target.closest('.terminal-find') && target!==getTerminal()?.textarea) return
      const find = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase()==='f'
      if (!find && !(term && e.key==='Escape')) return
      e.preventDefault()
      e.stopPropagation()
      if (find) open()
      else close()
    }
    window.addEventListener('keydown',key,true)
    return ()=>window.removeEventListener('keydown',key,true)
  })
  if (!term) return <Button label="搜索终端" icon="search" onClick={open}/>
  return <FindBar term={term} input={input} close={close} search={search} setSearch={setSearch}/>
}

function FindBar({term,input,close,search,setSearch}:{
  term:Terminal; input:React.RefObject<HTMLInputElement|null>; close:()=>void
  search:SearchHistory; setSearch:(next:SearchHistory)=>void
}) {
  const {query,entries} = search
  const [draft,setDraft] = useState<string>()
  const [sensitive,setSensitive] = useState(false)
  const [wholeWord,setWholeWord] = useState(false)
  const [index,select] = useState(0)
  const [revision,refresh] = useState(0)
  const [,scroll] = useState(0)
  const matches = useMemo(()=>findMatches(term,query,sensitive,wholeWord),[term,query,sensitive,wholeWord,revision])
  const {total:count,lineCount,firstLine,lastLine} = useMemo(
    ()=>searchSummary(matches.starts,matches.cols),[matches])
  const ordinal = matchOrdinal(index,count)
  const current = Math.max(0,ordinal-1)
  const top = term.buffer.active.viewportY
  const screen = term.element?.querySelector('.xterm-screen')
  useEffect(()=>{
    let timer = 0
    const update = ()=>refresh(n=>n+1)
    const writes = term.onWriteParsed(()=>{
      if (!timer && query) timer = window.setTimeout(()=>{timer=0;update()},150)
    })
    // Switch highlights immediately. The offline preview's reduced buffer
    // interface can still refresh through onWriteParsed.
    const {buffer} = term
    const switched = 'onBufferChange' in buffer && typeof buffer.onBufferChange==='function'
      ? buffer.onBufferChange(update) : undefined
    const resize = term.onResize(update)
    const viewport = term.onScroll(()=>scroll(n=>n+1))
    return ()=>{clearTimeout(timer);writes.dispose();switched?.dispose();resize.dispose();viewport.dispose()}
  },[term,query])

  function apply(next:SearchHistory) {
    if (next.query!==query) select(0)
    setSearch(next)
  }
  function reveal(i:number) {
    const row = Math.floor(matches.starts[i]/matches.cols)
    if (row<top || row>=top+term.rows) term.scrollToLine(Math.max(0,row-Math.floor(term.rows/2)))
  }
  // Keep the clamped selection when results grow again. Only explicit searches
  // and option changes reveal it, never incoming output or manual scrolling.
  useLayoutEffect(()=>{
    if (index!==current) select(current)
  },[index,current])
  useLayoutEffect(()=>{
    if (count) reveal(current)
  },[query,sensitive,wholeWord])
  function jump(next:number) {
    if (draft===undefined) setSearch(recordSearch(search))
    if (!count) return
    select(next)
    reveal(next)
    input.current?.focus()
  }
  function move(direction:1|-1) {
    jump(stepMatch(current,direction,count))
  }
  function option(label:string,caption:string,active:boolean,setActive:(value:boolean)=>void) {
    return <button type="button" className="square" aria-label={label} title={label} aria-pressed={active}
      disabled={draft!==undefined} onClick={()=>{setActive(!active);input.current?.focus()}}>{caption}</button>
  }
  return <div role="search" className="terminal-find" style={{containerType:'inline-size',flexWrap:'wrap',rowGap:0}}>
    {/* Fit the controls and a second line of counts inside the 40px toolbar content. */}
    <style>{`
      .terminal-find select {
        width:48px; font:inherit; background:var(--input); color:var(--text);
        border:1px solid var(--control-border); border-radius:5px
      }
      @container (max-width: 640px) {
        .terminal-find input { padding-block:3px }
        .terminal-find > span {
          order:1; flex-basis:100%; justify-content:center; font-size:min(11px, 3.8cqi); line-height:12px
        }
      }
      @container (max-width: 360px) {
        .terminal-find .square { width:24px }
        .terminal-find select.square { width:30px; appearance:none; text-align:center }
        .terminal-find input { margin-inline:0; padding-inline:4px }
      }
    `}</style>
    <select className="square" aria-label="搜索历史" title="搜索历史（搜索框内 Alt+↑ / Alt+↓）"
      value="" autoComplete="off" disabled={!entries.length || draft!==undefined}
      onChange={e=>{
        const value = e.currentTarget.value
        if (!value) return
        if (value===query) jump(0)
        else apply(recordSearch({entries,query:value}))
        input.current?.focus()
      }}>
      <option value="" disabled>历史</option>
      {entries.map(value=><option key={value} value={value}>{value}</option>)}
    </select>
    <input ref={input} autoFocus autoComplete="off" spellCheck={false} aria-label="搜索当前终端"
      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      placeholder="搜索当前终端" value={draft??query}
      onCompositionStart={e=>setDraft(e.currentTarget.value)}
      onCompositionEnd={e=>{setDraft(undefined);apply(editSearch(search,e.currentTarget.value))}}
      onChange={e=>{
        if (draft!==undefined || (e.nativeEvent as InputEvent).isComposing) setDraft(e.target.value)
        else apply(editSearch(search,e.target.value))
      }}
      onKeyDown={e=>{
        if (e.defaultPrevented || e.nativeEvent.isComposing || e.nativeEvent.keyCode===229 || draft!==undefined) return
        const direction = historyDirection(e)
        if (direction) {
          e.preventDefault()
          apply(navigateHistory(search,direction))
        } else if (e.key==='Enter') {
          e.preventDefault()
          move(e.shiftKey?-1:1)
        }
      }}/>
    <span style={{display:'flex',gap:6,whiteSpace:'nowrap'}}>
      <output aria-live="polite">{!query?'':count?ordinal+'/'+count:'无匹配'}</output>
      {count>0 && <span title="按匹配起点统计，当前缓冲区从第 1 行起算，自动折行另计">
        {lineCount}行 首行{firstLine} 末行{lastLine}
      </span>}
    </span>
    {option('区分大小写','Aa',sensitive,setSensitive)}
    {option('全词匹配','全词',wholeWord,setWholeWord)}
    <button type="button" className="square" aria-label="首个匹配" title="首个匹配"
      disabled={!count} onClick={()=>jump(0)}>首</button>
    <Button label="上一个匹配" icon="up" disabled={!count} onClick={()=>move(-1)}/>
    <Button label="下一个匹配" icon="down" disabled={!count} onClick={()=>move(1)}/>
    <button type="button" className="square" aria-label="末个匹配" title="末个匹配"
      disabled={!count} onClick={()=>jump(count-1)}>末</button>
    <Button label="关闭搜索" icon="close" onClick={close}/>
    {screen && createPortal(<div className="find-highlights" aria-hidden="true">
      {visibleMatches(matches,top,term.rows).map(({i,x,y,width})=>
        <i key={i+'-'+y} className={i===current?'current':''} style={{
          left:x*100/matches.cols+'%', top:y*100/term.rows+'%',
          width:width*100/matches.cols+'%', height:100/term.rows+'%',
        }}/>)}
    </div>,screen)}
  </div>
}
