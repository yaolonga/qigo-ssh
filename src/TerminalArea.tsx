import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { dividerSize, minSplitHeight, splitGeometry } from './terminalLayout'
import { formatSplitPercent, splitPresetState } from './splitPresets'

// Reserve space in the existing 27px headings. Absolute grid items follow
// the same lines as the panes without taking space from the divider or PTYs.
const presetStyles = `
  .terminal[data-layout] { --split-buttons:min(150px, 50%); --split-readout:112px }
  .terminal[data-layout] > .console[data-pane] > .pane-heading { container-type:inline-size }
  .terminal[data-layout] > [data-pane=first] > .pane-heading { padding-right:var(--split-readout) }
  .terminal[data-layout] > [data-pane=second] > .pane-heading { padding-left:var(--split-buttons) }
  .terminal > .split-readout {
    position:absolute; grid-area:1 / 1 / 2 / 2; top:5px; right:5px; margin:0; padding-inline:4px;
    font:12px/19px var(--mono); letter-spacing:0; color:var(--label)
  }
  .terminal > .split-presets {
    position:absolute; grid-area:1 / 3 / 2 / 4; top:3px; left:4px; margin:0; padding:1px;
    width:calc(var(--split-buttons) - 4px); height:25px; flex-wrap:wrap; row-gap:1px; user-select:none
  }
  .split-presets button { flex:1 0 23px; padding:0; font:12px/11px var(--mono) }
  .terminal[data-layout=stacked] > .split-presets { grid-area:3 / 1 / 4 / 2; left:auto; right:4px }
  .terminal[data-layout=stacked] > [data-pane=second] > .pane-heading { padding:0 var(--split-buttons) 0 0 }
  .terminal[data-layout=stacked] { container-type:inline-size }
  @container (min-width: 500px) {
    .terminal[data-layout=stacked] > [data-pane=first] > .pane-heading { padding:0 }
    .terminal[data-layout=stacked] > [data-pane=second] > .pane-heading { padding-right:calc(var(--split-buttons) + var(--split-readout)) }
    .terminal[data-layout=stacked] > .split-readout { grid-row:3 / 4; right:calc(var(--split-buttons) + 5px) }
  }
  @container (max-width: 240px) {
    .pane-heading > .pane-name {
      display:grid; grid-template-columns:auto minmax(0,1fr) auto; grid-template-rows:14px 12px;
      padding:0 4px; gap:0 4px; text-align:left; line-height:1
    }
    .pane-name span { grid-column:1 / -1; margin:0; font-size:11px; overflow:hidden; text-overflow:ellipsis }
    .pane-reconnect { padding:0 4px }
  }
`

// The keyed terminals stay under this same parent, even when the axis changes.
// Only the two visible panes take grid positions. Hidden tabs keep full layout.
export function TerminalArea({split,compact,children}:{split:boolean; compact:boolean; children:ReactNode}) {
  const node = useRef<HTMLDivElement>(null)
  const divider = useRef<HTMLDivElement>(null)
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

  const {stacked,span,min,ratio,presets} = splitPresetState(size.width,size.height,preferred,compact)
  const axis = stacked ? '上 / 下' : '左 / 右'
  const percent = formatSplitPercent(ratio)
  const tracks = `${ratio}fr ${dividerSize}px ${1-ratio}fr`
  const clamp = (value:number)=>setRatio(splitGeometry(size.width,size.height,value,compact).ratio)
  return <div ref={node} className="terminal" data-layout={split ? stacked?'stacked':'columns' : undefined}
    style={split ? {
      gridTemplateColumns:stacked?'1fr':tracks, gridTemplateRows:stacked?tracks:'1fr',
      // Leave room for the file controls on short screens.
      minHeight:stacked ? `clamp(${minSplitHeight}px, 100% - 100px, 330px)` : undefined,
    } : undefined}>
    {children}
    {split && <div ref={divider} className="pane-divider" role="separator" tabIndex={0}
      aria-label="调整终端窗格比例" title="拖动调整窗格大小，双击平分"
      aria-orientation={stacked?'horizontal':'vertical'}
      aria-valuetext={`${axis} ${percent}`}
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
    {split && <>
      <style>{presetStyles}</style>
      <span className="tag split-readout" title={`当前比例（${axis}）`}>{percent}</span>
      <div className="range split-presets" role="group" aria-label={`分屏比例预设（${axis}）`}>
        {presets.map(({label,actual,limited,pressed})=><button key={label} type="button"
          aria-pressed={pressed}
          title={`${axis} ${label} · ${limited?'受窗格最小尺寸限制，实际 ':''}${formatSplitPercent(actual)}`}
          onMouseDown={e=>e.preventDefault()}
          onClick={()=>{
            setRatio(actual)
            divider.current?.focus({preventScroll:true})
          }}>{label}</button>)}
      </div>
    </>}
  </div>
}
