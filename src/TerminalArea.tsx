import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { dividerSize, minSplitHeight, splitGeometry } from './terminalLayout'

// The keyed terminals stay under this same parent, even when the axis changes.
// Only the two visible panes take grid positions. Hidden tabs keep full layout.
export function TerminalArea({split,compact,children}:{split:boolean; compact:boolean; children:ReactNode}) {
  const node = useRef<HTMLDivElement>(null)
  const [size,measure] = useState({width:0,height:0})
  const [preferred,setRatio] = useState(.5)
  useLayoutEffect(()=>{
    if (!split) return
    const el = node.current!
    const read = ()=>{
      const {width,height} = el.getBoundingClientRect()
      measure({width,height})
    }
    read()
    const observer = new ResizeObserver(read)
    observer.observe(el)
    return ()=>observer.disconnect()
  },[split])

  const geometry = (value:number)=>splitGeometry(size.width,size.height,value,compact)
  const {stacked,span,min,ratio} = geometry(preferred)
  const tracks = `${ratio}fr ${dividerSize}px ${1-ratio}fr`
  const clamp = (value:number)=>setRatio(geometry(value).ratio)
  return <div ref={node} className="terminal" data-layout={split ? stacked?'stacked':'columns' : undefined}
    style={split ? {
      gridTemplateColumns:stacked?'1fr':tracks, gridTemplateRows:stacked?tracks:'1fr',
      // Leave room for the file controls on short screens.
      minHeight:stacked ? `clamp(${minSplitHeight}px, 100% - 100px, 330px)` : undefined,
    } : undefined}>
    {children}
    {split && <div className="pane-divider" role="separator" tabIndex={0}
      aria-label="调整终端窗格比例" title="拖动调整窗格大小，双击平分"
      aria-orientation={stacked?'horizontal':'vertical'}
      aria-valuemin={Math.round(min*100)} aria-valuemax={Math.round((1-min)*100)} aria-valuenow={Math.round(ratio*100)}
      onPointerDown={e=>{
        if (e.button!==0) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={e=>{
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
        const rect = node.current!.getBoundingClientRect()
        const point = stacked ? e.clientY-rect.top : e.clientX-rect.left
        clamp((point-dividerSize/2)/span)
      }}
      onDoubleClick={()=>setRatio(.5)}
      onKeyDown={e=>{
        if (e.key===(stacked?'ArrowUp':'ArrowLeft')) clamp(ratio-.05)
        else if (e.key===(stacked?'ArrowDown':'ArrowRight')) clamp(ratio+.05)
        else if (e.key==='Home') clamp(0)
        else if (e.key==='End') clamp(1)
        else return
        e.preventDefault()
      }}/>}
  </div>
}
