import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Backend } from './api'
import { Modal } from './Dialogs'
import { Icon } from './Icon'
import { cursors, defaults, fonts, settingsError, terminalOptions, type AppSettings } from './settings'
import {
  previewSettings, serializeSettings, settingLabels, settingsFileLimit, settingsFileName, type SettingsPreview,
} from './settingsIo'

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

function displayValue(key:keyof AppSettings, s:AppSettings) {
  switch (key) {
    case 'theme': return s.theme==='dark'?'深色':'浅色'
    case 'fontFamily': return fonts[s.fontFamily].label
    case 'fontSize': return s.fontSize+' 像素'
    case 'scrollback': return s.scrollback+' 行'
    case 'cursorStyle': return cursors[s.cursorStyle]
    case 'cursorBlink': return s.cursorBlink?'开':'关'
  }
}

function downloadSettings(settings:AppSettings) {
  const now = new Date()
  const file = new Blob([serializeSettings(settings,now)],{type:'application/json;charset=utf-8'})
  const link = document.createElement('a')
  const url = URL.createObjectURL(file)
  try {
    link.href = url
    link.download = settingsFileName(now)
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    window.setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
}

export function SettingsPanel({api,state,close}:{
  api:Backend; state:ReturnType<typeof useAppSettings>; close:()=>void
}) {
  const {settings,apply,loadError,loading,reload} = state
  const [draft,edit] = useState(()=>fields(settings))
  const [invalid,setInvalid] = useState('')
  const [failure,setFailure] = useState<{action:'save'|'reset'; message:string}>()
  const [pending,queue] = useState<{value:AppSettings; delay:number; importing?:boolean}>()
  const [writing,setWriting] = useState(false)
  const [closing,setClosing] = useState(false)
  const [confirm,setConfirm] = useState(false)
  const [resetting,setResetting] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const [reading,setReading] = useState(false)
  const [preview,setPreview] = useState<SettingsPreview>()
  const [fileStatus,setFileStatus] = useState<{message:string; error?:boolean}>()
  const busy = writing || !!pending || resetting || loading || reading
  const canImport = !busy && !closing && !loadError && !invalid && failure?.action!=='save'

  async function readFile(file:File) {
    if (!canImport) return
    setReading(true)
    setFailure(undefined)
    setFileStatus(undefined)
    try {
      if (file.size>settingsFileLimit) throw Error('设置文件不能超过 16 KiB。')
      const bytes = await file.arrayBuffer().catch(()=>null)
      if (!bytes) throw Error('无法读取设置文件，请重新选择。')
      setPreview(previewSettings(bytes,settings))
    } catch (e) {
      setFileStatus({error:true,message:'导入失败。'+(e instanceof Error ? e.message : '无法读取设置文件。')})
    } finally { setReading(false) }
  }

  function exportFile() {
    try {
      downloadSettings(settings)
      setFileStatus({message:'已发起设置下载'})
    } catch { setFileStatus({error:true,message:'无法导出设置，请检查当前窗口是否支持下载。'}) }
  }

  function change(patch:Partial<Draft>) {
    setFileStatus(undefined)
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
        .then(()=>{
          apply(pending.value)
          setFailure(undefined)
          if (pending.importing) {
            edit(fields(pending.value))
            setPreview(undefined)
            setFileStatus({message:api.preview?'已导入设置，仅本页生效':'已导入并保存设置'})
          }
        })
        .catch(e=>{ setFailure({action:'save',message:String(e)}); setClosing(false) })
        .finally(()=>setWriting(false))
    },closing ? 0 : pending.delay)
    return ()=>clearTimeout(timer)
  },[pending,writing,api,apply,closing])
  useEffect(()=>{ if (closing && !busy) close() },[closing,busy,close])

  function finish() {
    if (resetting || loading) return
    if (confirm) { setConfirm(false); return }
    if (preview && !busy) { setPreview(undefined); setFailure(undefined); return }
    if (busy && !reading) setClosing(true)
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

  if (preview) {
    const {errors,ignored,changes,next} = preview
    return <Modal title="导入设置预览" className="settings-panel" close={finish}>
      {errors.length>0 ? <div className="warning" role="alert">
        <strong>导入失败，未更改任何设置。</strong>
        {errors.map(error=><div key={error}>{error}</div>)}
      </div> : next ? <>
        <p role="status">将更改 {changes.length} 项设置，确认后对全部终端生效。</p>
        {changes.map(key=><p key={key}>
          <strong>{settingLabels[key]}</strong>　{displayValue(key,settings)} → <strong className="success">{displayValue(key,next)}</strong>
        </p>)}
        {next.scrollback<settings.scrollback && <div className="warning">
          减少回溯行数会丢弃超出上限的历史内容，无法恢复。
        </div>}
      </> : <p role="status">没有需要变更的设置。</p>}
      {ignored.length>0 && <p>已忽略 {ignored.length} 个未知字段。
        {ignored.slice(0,4).map((name,i)=><bdi key={i}> {name.length>40?name.slice(0,40)+'…':name}</bdi>)}
        {ignored.length>4 && ' …'}
      </p>}
      {failure && <div className="warning" role="alert">导入保存失败，原设置仍然生效。{failure.message}</div>}
      <footer style={{flexWrap:'wrap'}}>
        {busy && <span className="grow" role="status">保存中…</span>}
        <button disabled={busy} onClick={finish}>{next?'取消':'返回'}</button>
        {next && <button disabled={busy} className="primary" onClick={()=>{
          setFailure(undefined)
          queue({value:next,delay:0,importing:true})
        }}>{failure?'重试导入':'确认导入'}</button>}
      </footer>
    </Modal>
  }

  const error = failure?.message || invalid || loadError
  const status = fileStatus?.error ? '' : fileStatus?.message ?? (error ? '' : api.preview?'仅本页生效，刷新后重置':'自动保存到本机')
  const sample = terminalOptions(settings)
  return <Modal title="应用设置" className="settings-panel" close={finish}>
    {confirm ? <>
      <p>{api.preview?'将重置本页的演示设置。':'将用默认值替换本机的应用设置文件。'}全部终端将立即恢复默认设置，超出 5000 行的回溯内容会被丢弃。此操作无法撤销。</p>
      {loadError && <div className="warning">原文件会被覆盖。若需保留，请先取消并备份 settings.json。</div>}
      <footer style={{flexWrap:'wrap'}}>
        <button disabled={resetting} onClick={()=>setConfirm(false)}>取消</button>
        <button disabled={resetting} className="remove" onClick={()=>void reset()}>确认重置</button>
      </footer>
    </> : <>
      {loadError ? <p>当前暂用默认值，已暂停自动保存。可修复原文件后重新读取，或恢复默认设置。</p> : <>
        <div className="settings-sample" aria-hidden="true"
          style={{fontFamily:sample.fontFamily,fontSize:sample.fontSize,flexWrap:'wrap',minHeight:'min-content'}}>
          <span>demo</span>
          <div style={{display:'flex',alignItems:'center'}}>~ $ ls -la<i className={'cursor-'+settings.cursorStyle+(settings.cursorBlink?' blink':'')}/></div>
        </div>
        <fieldset disabled={closing || reading} className="settings-fields"
          style={{minWidth:0,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,170px),1fr))'}}>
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
        <div className="process-tools" style={{marginInline:0}}>
          <small style={{flex:'1 1 210px'}}>修改对全部终端生效。减少回溯行数会丢弃超出上限的历史内容。</small>
          <span hidden><input type="file" accept=".json,application/json" ref={el=>{
            picker.current = el
            // The file picker's cancel event would also close the parent dialog.
            if (el) el.oncancel = e=>e.stopPropagation()
          }} onChange={e=>{
            const file = e.currentTarget.files?.[0]
            e.currentTarget.value = ''
            if (file) void readFile(file)
          }}/></span>
          <div style={{flexWrap:'wrap'}}>
            <button disabled={!canImport} title="选择设置 JSON 文件预览变更，最多 16 KiB" onClick={()=>picker.current?.click()}>
              <Icon name="upload"/>导入设置</button>
            <button disabled={busy || closing} title="导出当前已生效的设置为 JSON" onClick={exportFile}>
              <Icon name="download"/>导出设置</button>
          </div>
        </div>
      </>}
      {fileStatus?.error && <div className="warning" role="alert">{fileStatus.message}</div>}
      {error && <div role="alert" className="warning">{error}{!loadError && failure?.action!=='reset' && ' 关闭将放弃未保存的修改。'}</div>}
      <footer style={{flexWrap:'wrap'}}>
        <button className="reset-settings" disabled={busy} onClick={()=>{setFileStatus(undefined); setConfirm(true)}}>恢复默认</button>
        <span className="grow" role="status">{busy ? (loading || reading?'读取中…':'保存中…') : status}</span>
        {loadError && <button disabled={busy} onClick={()=>void reload()}>重新读取</button>}
        {failure?.action==='save' && <button disabled={busy} onClick={()=>change({})}>重试</button>}
        <button className="primary" disabled={closing || loading} onClick={finish}>{error?'关闭':'完成'}</button>
      </footer>
    </>}
  </Modal>
}
