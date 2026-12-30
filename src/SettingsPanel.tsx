import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import type { Backend } from './api'
import { Modal } from './Dialogs'
import { cursors, defaults, fonts, settingsError, terminalOptions, type AppSettings } from './settings'

export function useAppSettings(api:Backend, notify:(message:string)=>void) {
  const [settings,setSettings] = useState(defaults)
  const [loading,setLoading] = useState(true)
  const [loadError,setLoadError] = useState('')
  const apply = useCallback((value:AppSettings) => {
    setSettings(value)
    setLoadError('')
  },[])
  const reload = useCallback(async () => {
    setLoading(true)
    try {
      const value = await api.invoke('get_settings',undefined)
      const error = settingsError(value)
      if (error) throw Error(error)
      apply(value)
    } catch (e) {
      setLoadError(String(e))
      notify('应用设置读取失败，暂用默认值。请打开「应用设置」处理。')
    } finally { setLoading(false) }
  },[api,apply,notify])
  useEffect(()=>{ void reload() },[reload])
  useLayoutEffect(()=>{
    document.documentElement.dataset.theme = settings.theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content',terminalOptions(settings).theme.background)
  },[settings.theme])
  return {settings,loading,loadError,apply,reload}
}

const fields = (s:AppSettings) => ({...s,fontSize:String(s.fontSize),scrollback:String(s.scrollback)})
type Draft = ReturnType<typeof fields>

export function SettingsPanel({api,state,close}:{
  api:Backend; state:ReturnType<typeof useAppSettings>; close:()=>void
}) {
  const {settings,apply,loadError,loading,reload} = state
  const [draft,edit] = useState(()=>fields(settings))
  const [invalid,setInvalid] = useState('')
  const [failure,setFailure] = useState<{action:'save'|'reset'; message:string}>()
  const [pending,queue] = useState<{value:AppSettings; delay:number}>()
  const [writing,setWriting] = useState(false)
  const [closing,setClosing] = useState(false)
  const [confirm,setConfirm] = useState(false)
  const [resetting,setResetting] = useState(false)
  const busy = writing || !!pending || resetting || loading

  function change(patch:Partial<Draft>) {
    const next = {...draft,...patch}
    edit(next)
    const value = {...next,fontSize:Number(next.fontSize),scrollback:Number(next.scrollback)}
    const error = settingsError(value)
    setInvalid(error)
    setFailure(undefined)
    // Avoid trimming history to an intermediate number while typing, e.g. 1000 → 10000.
    queue(error ? undefined : {value, delay:'fontSize' in patch || 'scrollback' in patch ? 400 : 0})
  }

  // Serialize writes. Keep only the latest edit made during an in-flight save.
  useEffect(()=>{
    if (!pending || writing) return
    const timer = window.setTimeout(()=>{
      queue(undefined)
      setWriting(true)
      api.invoke('save_settings',{settings:pending.value})
        .then(()=>{ apply(pending.value); setFailure(undefined) })
        .catch(e=>{ setFailure({action:'save',message:String(e)}); setClosing(false) })
        .finally(()=>setWriting(false))
    },closing ? 0 : pending.delay)
    return ()=>clearTimeout(timer)
  },[pending,writing,api,apply,closing])
  useEffect(()=>{ if (closing && !busy) close() },[closing,busy,close])

  function finish() {
    if (resetting || loading) return
    if (confirm) { setConfirm(false); return }
    if (busy) setClosing(true)
    else close()
  }

  async function reset() {
    setResetting(true)
    setFailure(undefined)
    try {
      const value = await api.invoke('reset_settings',undefined)
      apply(value)
      edit(fields(value))
      setInvalid('')
    } catch (e) { setFailure({action:'reset',message:'恢复默认设置失败。'+String(e)}) }
    finally { setResetting(false); setConfirm(false) }
  }

  const error = failure?.message || invalid || loadError
  const sample = terminalOptions(settings)
  return <Modal title="应用设置" className="settings-panel" close={finish}>
    {confirm ? <>
      <p>{api.preview?'将重置本页的演示设置。':'将用默认值替换本机的应用设置文件。'}全部终端将立即恢复默认设置，超出 5000 行的回溯内容会被丢弃。此操作无法撤销。</p>
      {loadError && <div className="warning">原文件会被覆盖。若需保留，请先取消并备份 settings.json。</div>}
      <footer>
        <button disabled={resetting} onClick={()=>setConfirm(false)}>取消</button>
        <button disabled={resetting} className="remove" onClick={()=>void reset()}>确认重置</button>
      </footer>
    </> : <>
      {loadError ? <p>当前暂用默认值，已暂停自动保存。可修复原文件后重新读取，或恢复默认设置。</p> : <>
        <div className="settings-sample" aria-hidden="true" style={{fontFamily:sample.fontFamily,fontSize:sample.fontSize}}>
          <span>demo</span> ~ $ ls -la<i className={'cursor-'+settings.cursorStyle+(settings.cursorBlink?' blink':'')}/>
        </div>
        <fieldset disabled={closing} className="settings-fields">
          <div>界面与终端主题
            <div className="segmented" role="group" aria-label="主题">
              {(['dark','light'] as const).map(theme=><button key={theme} type="button" aria-pressed={draft.theme===theme}
                className={draft.theme===theme?'selected':''} onClick={()=>draft.theme!==theme && change({theme})}>{theme==='dark'?'深色':'浅色'}</button>)}
            </div>
          </div>
          <label>终端字体
            <select name="fontFamily" value={draft.fontFamily} onChange={e=>change({fontFamily:e.target.value as AppSettings['fontFamily']})}>
              {Object.entries(fonts).map(([key,f])=><option key={key} value={key}>{f.label}</option>)}
            </select>
          </label>
          <label>终端字号 <small>10–24 像素</small>
            <input type="number" name="fontSize" min={10} max={24} step={1} value={draft.fontSize}
              onChange={e=>change({fontSize:e.target.value})}/>
          </label>
          <label>滚动回溯行数 <small>1000–50000</small>
            <input type="number" name="scrollback" min={1000} max={50000} step={1} value={draft.scrollback}
              onChange={e=>change({scrollback:e.target.value})}/>
          </label>
          <div>光标样式
            <div className="segmented" role="group" aria-label="光标样式">
              {(Object.keys(cursors) as AppSettings['cursorStyle'][]).map(cursorStyle=><button key={cursorStyle}
                aria-pressed={draft.cursorStyle===cursorStyle} className={draft.cursorStyle===cursorStyle?'selected':''}
                onClick={()=>draft.cursorStyle!==cursorStyle && change({cursorStyle})}>{cursors[cursorStyle]}</button>)}
            </div>
          </div>
          <label className="check"><input type="checkbox" name="cursorBlink" checked={draft.cursorBlink}
            onChange={e=>change({cursorBlink:e.target.checked})}/>光标闪烁</label>
        </fieldset>
        <p>修改对全部终端生效。减少回溯行数会丢弃超出上限的历史内容。</p>
      </>}
      {error && <div role="alert" className="warning">{error}{!loadError && failure?.action!=='reset' && ' 关闭将放弃未保存的修改。'}</div>}
      <footer>
        <button className="reset-settings" disabled={busy} onClick={()=>setConfirm(true)}>恢复默认</button>
        <span className="grow" role="status">{busy ? (loading?'读取中…':'保存中…') : error ? '' : api.preview?'仅本页生效，刷新后重置':'自动保存到本机'}</span>
        {loadError && <button disabled={busy} onClick={()=>void reload()}>重新读取</button>}
        {failure?.action==='save' && <button disabled={busy} onClick={()=>change({})}>重试</button>}
        <button className="primary" disabled={closing || loading} onClick={finish}>{error?'关闭':'完成'}</button>
      </footer>
    </>}
  </Modal>
}
