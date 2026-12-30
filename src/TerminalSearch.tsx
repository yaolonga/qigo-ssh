import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Terminal } from '@xterm/xterm'
import { Button, Icon } from './Icon'
import { findMatches, stepMatch, visibleMatches } from './findMatches'
import { matchOrdinal, searchSummary } from './searchSummary'

type Props = { getTerminal:()=>Terminal|undefined; blocked:boolean }

// The toolbar mounts a fresh instance when the active session changes.
export function TerminalSearch({getTerminal,blocked}:Props) {
  const [term,show] = useState<Terminal>()
  const input = useRef<HTMLInputElement>(null)
  function open() {
    if (!term) show(getTerminal())
    else { input.current?.focus(); input.current?.select() }
  }
  function close() {
    show(undefined)
    term?.focus()
  }
  useEffect(()=>{
    // Capture before xterm encodes Ctrl+F or Escape as shell input.
    function key(e:KeyboardEvent) {
      if (blocked || e.isComposing || e.defaultPrevented) return
      const target = e.target
      if (target instanceof HTMLElement && target.closest('input,textarea,select,[contenteditable]') &&
          target!==input.current && target!==getTerminal()?.textarea) return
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
  return <FindBar term={term} input={input} close={close}/>
}

function FindBar({term,input,close}:{
  term:Terminal; input:React.RefObject<HTMLInputElement|null>; close:()=>void
}) {
  const [query,setQuery] = useState('')
  const [sensitive,toggle] = useState(false)
  const [index,select] = useState(0)
  const [revision,refresh] = useState(0)
  const [,scroll] = useState(0)
  const matches = useMemo(()=>findMatches(term,query,sensitive),[term,query,sensitive,revision])
  const {total:count,lineCount,firstLine,lastLine} = useMemo(
    ()=>searchSummary(matches.starts,matches.cols),[matches])
  const ordinal = matchOrdinal(index,count)
  const current = ordinal-1
  const top = term.buffer.active.viewportY
  const screen = term.element?.querySelector('.xterm-screen')
  useEffect(()=>{
    let timer = 0
    const update = ()=>refresh(n=>n+1)
    const writes = term.onWriteParsed(()=>{
      if (!timer && query) timer = window.setTimeout(()=>{timer=0;update()},150)
    })
    const resize = term.onResize(update)
    const viewport = term.onScroll(()=>scroll(n=>n+1))
    return ()=>{clearTimeout(timer);writes.dispose();resize.dispose();viewport.dispose()}
  },[term,query])

  function reveal(i:number) {
    const row = Math.floor(matches.starts[i]/matches.cols)
    if (row<top || row>=top+term.rows) term.scrollToLine(Math.max(0,row-Math.floor(term.rows/2)))
  }
  // New searches jump to their first result. Incoming output and manual
  // scrolling only refresh the highlights, so they cannot drag the view back.
  useLayoutEffect(()=>{
    if (count) reveal(0)
  },[query,sensitive])
  function jump(next:number) {
    if (!count) return
    select(next)
    reveal(next)
    input.current?.focus()
  }
  function move(direction:1|-1) {
    jump(stepMatch(current,direction,count))
  }
  return <div role="search" className="terminal-find" style={{containerType:'inline-size',flexWrap:'wrap',rowGap:0}}>
    {/* Fit the controls and a second line of counts inside the 40px toolbar content. */}
    <style>{`
      @container (max-width: 600px) {
        .terminal-find input { padding-block:3px }
        .terminal-find > span {
          order:1; flex-basis:100%; justify-content:center; font-size:min(11px, 3.8cqi); line-height:12px
        }
      }
    `}</style>
    <Icon name="search" size={15}/>
    <input ref={input} autoFocus autoComplete="off" spellCheck={false} aria-label="搜索当前终端"
      placeholder="搜索当前终端" value={query} onChange={e=>{setQuery(e.target.value);select(0)}}
      onKeyDown={e=>{
        if (e.key!=='Enter' || e.nativeEvent.isComposing) return
        e.preventDefault()
        move(e.shiftKey?-1:1)
      }}/>
    <span style={{display:'flex',gap:6,whiteSpace:'nowrap'}}>
      <output aria-live="polite">{!query?'':count?ordinal+'/'+count:'无匹配'}</output>
      {count>0 && <span title="按匹配起点统计，当前缓冲区从第 1 行起算，自动折行另计">
        {lineCount}行 首行{firstLine} 末行{lastLine}
      </span>}
    </span>
    <button className="square" aria-label="区分大小写" title="区分大小写" aria-pressed={sensitive}
      onClick={()=>{toggle(!sensitive);select(0);input.current?.focus()}}>Aa</button>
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
