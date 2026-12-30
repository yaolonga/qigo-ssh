import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Backend } from './api'
import type { terminalText } from './terminalText'
import { terminalExportStats } from './terminalExportStats'
import { Button, Icon } from './Icon'

export type TerminalSnapshot = ReturnType<typeof terminalText> & {profileId:string; fileName:string}

export function TerminalExport({api,snapshot,close}:{api:Backend; snapshot:TerminalSnapshot; close:()=>void}) {
  const {text,lines,bytes,truncated,fileName,profileId} = snapshot
  const stats = useMemo(()=>terminalExportStats(text),[text])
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
      {!text && <b>当前快照没有可导出的文本。</b>}
      {truncated && <b>已截断，仅保留最近的文本。</b>}</p>
    <div className="container-summary" role="group" aria-label="导出快照统计"
      style={{marginInline:0,gap:'4px 12px',justifyContent:'flex-start',overflowWrap:'anywhere'}}>
      <span>共 {stats.characters.toLocaleString('zh-CN')} 个字符</span>
      <span>空行 {stats.emptyLines}</span>
      <span>非空行 {stats.nonEmptyLines}</span>
      <span>含制表符 {stats.tabLines} 行</span>
      <span>最长行 {stats.longestLineLength.toLocaleString('zh-CN')} 个字符
        {stats.longestLineNumber>0 && `（第 ${stats.longestLineNumber} 行）`}</span>
      <span>非空行平均 {stats.averageNonEmptyLineLength.toLocaleString('zh-CN',{maximumFractionDigits:2})} 个字符</span>
    </div>
    <p>按 LF 分行，末尾换行不另计空行。按 Unicode 码点计数，双宽字符计 1 个。总字符数含 LF，行长不含 LF。</p>
    <pre aria-label="终端文本预览">{text.length>2000?'…'+text.slice(-2000).replace(/^[\uDC00-\uDFFF]/,''):text}</pre>
    <div role="status">{message || (api.preview?'演示模式 · 仅模拟复制与保存':'保存时请选择新文件名。')}</div>
    <footer>
      <button disabled={busy || !text} onClick={()=>void copy()}><Icon name="copy"/>复制文本</button>
      <button disabled={busy || !text} className="primary" onClick={()=>void save()}><Icon name="download"/>保存为 .txt</button>
    </footer>
  </dialog>
}
