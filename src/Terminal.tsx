import { useEffect, useLayoutEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { terminalOptions, type AppSettings, type Palette } from './settings'
import { address, type Backend, type Profile, type Size, type Ticket } from './api'
import { terminalClosed } from './broadcast'

export type Tab = {
  id: string; profile: Profile; phase: 'opening' | 'live' | 'closed'; size?: Size
}
export const phaseLabel = {opening:'连接中',live:'已连接',closed:'已断开 · 只读'}
export type Controls = {
  terminal:Terminal; clear:()=>void; focus:()=>void; fill:(command:string,name:string)=>boolean
  broadcast:(data:string,enter:boolean)=>Promise<void>
}

type Props = {
  api: Backend; tab: Tab; active: boolean; blockInput: boolean; settings: AppSettings; palette: Palette
  position?:'first'|'second'; activate:()=>void; reconnect:()=>void
  takeTicket: (id: string) => Ticket
  update: (id: string, patch: Partial<Tab>) => void
  register: (id: string, c?: Controls) => void
  error: (message: string) => void
}

export function TerminalPane({ api, tab, active, position, activate, reconnect, blockInput, settings, palette, takeTicket, update, register, error }: Props) {
  const node = useRef<HTMLDivElement>(null)
  // Gate ordinary typing independently of explicit broadcast and snippet writes.
  const blocked = useRef(blockInput || !active)
  useLayoutEffect(()=>{ blocked.current = blockInput || !active },[blockInput,active])
  const initialSettings = useRef({settings,palette})
  const terminal = useRef<{term:Terminal; resize:()=>void} | null>(null)
  const sessionId = tab.id
  const id = tab.profile.id
  useEffect(() => {
    const el = node.current!
    const term = new Terminal({
      ...terminalOptions(initialSettings.current.settings,initialSettings.current.palette), lineHeight:1.38, allowProposedApi:false,
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(el)
    let live = false, disposed = false, ended = false
    let unlisten: (() => void) | undefined
    const resize = () => {
      if (el.clientWidth && el.clientHeight) fit.fit()
    }
    terminal.current = {term,resize}
    // Coalesce drag/window resize bursts before reflowing scrollback and
    // sending the resulting dimensions through the existing onResize path.
    let pending = 0
    const observer = new ResizeObserver(()=>{
      clearTimeout(pending)
      pending = window.setTimeout(resize,90)
    })
    observer.observe(el)
    resize()
    register(sessionId, {
      terminal:term,
      clear: () => { term.clear(); term.focus() },
      focus: () => term.focus(),
      fill: (command,name) => {
        if (!live || disposed) return false
        // After a resize xterm can still be in scrollback mode even at the
        // bottom. Target the last line so the input and next prompt stay visible.
        term.scrollToLine(term.buffer.active.length - 1)
        // Share the input queue, but only explicit fills carry a snippet name.
        void enqueue(command, {snippetName:name})
        return true
      },
      broadcast: (data,broadcastEnter) => enqueue(data,{broadcastEnter}),
    })
    const dimensions = () => ({ cols: term.cols, rows: term.rows })
    term.onResize(size => {
      update(sessionId,{size})
      if (live) api.invoke('terminal_resize',{ sessionId,...size }).catch(e => error(String(e)))
    })
    let queue = Promise.resolve()
    function enqueue(data:string, options?:{snippetName:string}|{broadcastEnter:boolean}) {
      const broadcast = options && 'broadcastEnter' in options
      const task = queue.then(async () => {
        if (!live || disposed) {
          if (broadcast) throw Error(terminalClosed)
          return
        }
        await api.invoke('terminal_input',{sessionId,data,...options})
      })
      // Keep the queue usable after rejection, but let the panel observe this
      // particular write. Never surface its raw IPC error in a toast.
      queue = task.catch(e=>{ if (!broadcast) error(String(e)) })
      return task
    }
    term.onData(data => { if (live && !blocked.current) void enqueue(data) })
    term.attachCustomKeyEventHandler(event => {
      if (event.type === 'keydown' && event.ctrlKey && event.shiftKey && event.code === 'KeyC' && term.hasSelection()) {
        if (navigator.clipboard) {
          navigator.clipboard.writeText(term.getSelection()).catch(() => error('无法写入剪贴板'))
        } else error('系统剪贴板不可用')
        return false
      }
      return true
    })
    function close(reason?: string) {
      if (disposed || ended) return
      ended = true
      live = false
      term.writeln('\r\n\x1b[33m[ ' + (reason || '连接已关闭') + ' ]\x1b[0m')
      update(sessionId,{ phase:'closed' })
    }
    async function start() {
      unlisten = await api.listen(sessionId, event => {
        if (disposed) return
        if (event.data) term.write(new Uint8Array(event.data))
        if (event.closed) close(event.error)
      })
      if (disposed) { unlisten(); return }
      const initial = dimensions()
      const request = api.invoke('connect',{ id,sessionId,...initial,...takeTicket(sessionId) })
      const {usageWarning,...profile} = await request
      if (disposed) { await api.invoke('disconnect',{sessionId}); return }
      if (ended) return
      live = true
      update(sessionId,{ profile,phase:'live',size:dimensions() })
      if (usageWarning) error(usageWarning)
      if (term.rows !== initial.rows || term.cols !== initial.cols) {
        await api.invoke('terminal_resize',{sessionId,...dimensions()}).catch(e=>error(String(e)))
      }
    }
    start().catch(e => { if (!disposed) { close(String(e)); error(String(e)) } })
    return () => {
      disposed = true
      observer.disconnect()
      clearTimeout(pending)
      register(sessionId)
      unlisten?.()
      terminal.current = null
      term.dispose()
      if (live) api.invoke('disconnect',{ sessionId }).catch(e => error(String(e)))
    }
  },[api,sessionId,id,update,register,error,takeTicket])

  // Keep the PTY, input queue and scrollback alive. Hidden panes still have layout.
  useEffect(() => {
    const pane = terminal.current
    if (!pane) return
    pane.term.options = terminalOptions(settings,palette)
    pane.resize()
  },[settings,palette])

  useEffect(() => {
    if (active && !blocked.current) terminal.current?.term.focus()
  },[active,position])
  const visible = active || !!position
  return <div className="console" data-pane={position} data-active={active} aria-hidden={!visible}
    style={{visibility:visible ? 'visible' : 'hidden'}}
    onFocus={e=>{if (visible && !active && terminal.current?.term.textarea?.isSameNode(e.target)) activate()}}
    onClick={e=>{if (!(e.target as HTMLElement).closest('button')) activate()}}>
    {position && <div className="pane-heading">
      <button className="pane-name" title={address(tab.profile)} onClick={activate} aria-pressed={active}>
        <i className={'dot'+(tab.phase==='live'?' on':'')}/><bdi>{tab.profile.name}</bdi>
        {active && <strong>当前</strong>}<span>{phaseLabel[tab.phase]}</span>
      </button>
      {tab.phase==='closed' && <button className="pane-reconnect" onClick={reconnect}>重新连接</button>}
    </div>}
    <div className="terminal-body" ref={node}/>
    {visible && tab.phase==='opening' && <div className="hint">正在建立 SSH 连接…</div>}
    {active && !position && tab.phase==='closed' && <button className="primary reconnect" onClick={reconnect}>重新连接</button>}
  </div>
}
