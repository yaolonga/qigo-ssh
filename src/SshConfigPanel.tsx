import { useRef, useState } from 'react'
import type { Backend, ImportSummary, SshConfigPreview } from './api'
import { Modal } from './Dialogs'
import { Icon } from './Icon'

const pageSize = 80

export function SshConfigPanel({api,initial,close,done}:{
  api:Backend; initial:SshConfigPreview; close:()=>void; done:(summary:ImportSummary)=>Promise<void>
}) {
  const [preview,setPreview] = useState(initial)
  const [busy,setBusy] = useState(false)
  const [error,warn] = useState('')
  const [page,setPage] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const {rows,token,rename,warnings,total} = preview
  const count = rows.filter(row=>row.requested && !row.blocked).length
  const all = count > 0 && rows.every(row=>row.requested || row.blocked)
  const pages = Math.ceil(rows.length/pageSize)
  const start = page*pageSize

  async function perform(run:()=>Promise<void>) {
    if (busy) return
    setBusy(true); warn('')
    try { await run() }
    catch (e) { warn(String(e)) }
    finally { setBusy(false) }
  }
  function select(policy:boolean, toggle?:number | 'all') {
    // Keep the user's choices when a conflict or dependency temporarily
    // prevents a row from being imported. The backend returns the final plan.
    const selected = rows.flatMap((row,i)=>{
      const wanted = toggle==='all' ? !all : toggle===i ? !row.requested : row.requested
      return wanted ? [i] : []
    })
    void perform(async()=>setPreview(await api.invoke('select_ssh_config',{token,selected,rename:policy})))
  }
  function cancel() {
    void perform(async()=>{
      await api.invoke('cancel_ssh_config',{token})
      close()
    })
  }
  function confirm() {
    if (count) void perform(async()=>done(await api.invoke('confirm_ssh_config',{token})))
  }
  function go(next:number) {
    setPage(next)
    list.current?.scrollTo(0,0)
  }

  return <Modal title="导入 OpenSSH 配置" className="ssh-config" close={cancel}>
    <div className="ssh-import-intro">
      {api.preview && <span className="demo">演示样例 · 仅本页内存</span>}
      仅添加新连接，私钥只保存路径。新连接未固定指纹，MCP 默认关闭。
    </div>
    <div className="ssh-import-tools">
      <label className="check"><input type="checkbox" checked={all} disabled={busy || !rows.length}
        ref={el=>{if (el) el.indeterminate = count>0 && !all}} onChange={()=>select(rename,'all')}/>全选</label>
      <span className="grow"/>
      <label htmlFor="ssh-conflicts">同名或同一登录目标</label>
      <select id="ssh-conflicts" disabled={busy} value={rename?'rename':'skip'} onChange={e=>select(e.target.value==='rename')}>
        <option value="skip">跳过冲突</option>
        <option value="rename">自动重命名</option>
      </select>
    </div>
    <div className="ssh-import-list" ref={list} aria-busy={busy}>
      {warnings.length>0 && <details open={warnings.length<=5}>
        <summary>文件提示（{warnings.length}）</summary>
        {warnings.map((text,i)=><div key={i}>{text}</div>)}
      </details>}
      {rows.length===0 ? <div className="hint">未找到可导入的 Host 连接。</div> :
        <table aria-label="OpenSSH 导入预览">
          <thead><tr><th>名称</th><th>地址</th><th>端口</th><th>用户名</th><th>跳板机</th></tr></thead>
          {rows.slice(start,start+pageSize).map((row,i)=>{
            const checked = row.requested && !row.blocked
            return <tbody key={row.line} className={checked?'chosen':''}>
              <tr>
                <td><label className="check">
                  <input type="checkbox" disabled={busy || !!row.blocked} checked={checked}
                    aria-label={'选择 '+row.name} onChange={()=>select(rename,start+i)}/>
                  <strong>{row.name}</strong>
                </label></td>
                <td>{row.host}</td><td>{row.port}</td>
                <td>{row.username || '待补填'}{row.key && <span className="ssh-key"><Icon name="key" size={12}/>私钥</span>}</td>
                <td>{row.jump ?? (row.blocked ? '—' : '直连')}</td>
              </tr>
              <tr><td colSpan={5} className="ssh-import-notes">
                <span>第 {row.line} 行</span>
                {!!row.aliases.length && <span>其他别名（不单独导入） {row.aliases.join('、')}</span>}
                {row.warnings.map((w,k)=><span className="ssh-warn" key={k}>{w}</span>)}
                {row.blocked && <b>跳过 · {row.blocked}</b>}
              </td></tr>
            </tbody>
          })}
        </table>}
    </div>
    {error && <div className="warning" role="alert">{error}</div>}
    <footer>
      <output aria-live="polite">已选 {count} 条，跳过 {total-count} 条</output>
      {pages>1 && <>
        <button disabled={page===0} onClick={()=>go(page-1)}>上一页</button>
        {page+1}/{pages}
        <button disabled={page+1>=pages} onClick={()=>go(page+1)}>下一页</button>
      </>}
      <span className="grow"/>
      <button disabled={busy} onClick={cancel}>取消</button>
      <button className="primary" disabled={busy || !count} onClick={confirm}>确认导入</button>
    </footer>
  </Modal>
}
