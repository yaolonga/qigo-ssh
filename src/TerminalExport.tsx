import { useLayoutEffect, useRef, useState } from 'react'
import type { Backend } from './api'
import type { terminalText } from './terminalText'
import { Button, Icon } from './Icon'

export type TerminalSnapshot = ReturnType<typeof terminalText> & {profileId:string; fileName:string}

export function TerminalExport({api,snapshot,close}:{api:Backend; snapshot:TerminalSnapshot; close:()=>void}) {
  const {text,lines,bytes,truncated,fileName,profileId} = snapshot
  const [busy,wait] = useState(false)
  const [message,report] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{
    const panel = dialog.current!
    panel.showModal()
    // Close before unmount so the browser restores the previous input focus.
    return ()=>panel.close()
  },[])
  async function copy() {
    wait(true)
    let success = false
    try {
      if (!api.preview) await navigator.clipboard.writeText(text)
      success = true
      report(api.preview?'已模拟复制，未写入系统剪贴板。':'已复制终端文本。')
    } catch { report('无法写入剪贴板，请检查权限或保存为文件。') }
    finally { wait(false) }
    void api.invoke('audit_terminal_copy',{profileId,success}).catch(()=>{})
  }
  async function save() {
    wait(true)
    report('')
    try {
      const saved = await api.invoke('export_terminal_text',{profileId,fileName,text})
      report(!saved?'已取消保存。':api.preview?'已模拟保存，未写入实际文件。':'已保存终端文本。')
    } catch {
      report('保存失败，请在应用数据目录外选择新的 .txt 文件，并检查权限和磁盘空间。')
    } finally { wait(false) }
  }
  return <dialog ref={dialog} className="terminal-export" aria-labelledby="export-title"
    onCancel={e=>{e.preventDefault(); if (!busy) close()}}>
    <header><h2 id="export-title">导出终端文本</h2><Button label="关闭" icon="close" disabled={busy} onClick={close}/></header>
    <p className="export-notice">文本可能包含敏感信息，请核对后再复制或保存。</p>
    <strong>{fileName}</strong>
    <p>{lines} 行 · {bytes.toLocaleString('zh-CN')} 字节 · UTF-8
      {truncated && <b>已截断，仅保留最近的文本。</b>}</p>
    <pre aria-label="终端文本预览">{text.length>2000?'…'+text.slice(-2000).replace(/^[\uDC00-\uDFFF]/,''):text}</pre>
    <div role="status">{message || (api.preview?'演示模式 · 仅模拟复制与保存':'保存时请选择新文件名。')}</div>
    <footer>
      <button disabled={busy} onClick={()=>void copy()}><Icon name="copy"/>复制文本</button>
      <button disabled={busy} className="primary" onClick={()=>void save()}><Icon name="download"/>保存为 .txt</button>
    </footer>
  </dialog>
}
