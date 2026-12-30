import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Backend, ImportSummary, SshConfigPreview } from './api'
import { Modal } from './Dialogs'
import { Icon } from './Icon'
import { nextSort, sortSshConfig, sshConfigColumns, type SshConfigColumn, type SshConfigSort } from './sshConfigSort'
import { sshConfigCsv, sshConfigFileName, sshConfigFilters, sshConfigSummary, type SshConfigFilter } from './sshConfigSummary'

const pageSize = 80
const columns = Object.keys(sshConfigColumns) as SshConfigColumn[]

export function SshConfigPanel({api,initial,close,done}:{
  api:Backend; initial:SshConfigPreview; close:()=>void; done:(summary:ImportSummary)=>Promise<void>
}) {
  const [preview,setPreview] = useState(initial)
  const [busy,setBusy] = useState(false)
  const [error,warn] = useState('')
  const [downloadFailed,setDownloadFailed] = useState(false)
  const [filter,setFilter] = useState<SshConfigFilter>('all')
  const [warningsOnly,setWarningsOnly] = useState(false)
  const [sort,setSort] = useState<SshConfigSort>(null)
  const [page,setPage] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const {rows,token,rename,warnings,total} = preview
  const {counts,matches:filtered} = useMemo(()=>sshConfigSummary(rows,filter,warningsOnly),[rows,filter,warningsOnly])
  const matches = useMemo(()=>sortSshConfig(filtered,sort),[filtered,sort])
  const disabled = busy || !matches.length
  const direction = (column:SshConfigColumn)=>sort?.column!==column ? undefined : sort.descending ? 'descending' : 'ascending'
  const count = counts.ready
  const all = count > 0 && rows.every(row=>row.requested || row.blocked)
  const pages = Math.ceil(matches.length/pageSize)
  const start = page*pageSize

  // Replanning can remove the last match on the current page.
  useLayoutEffect(()=>{
    if (page>0 && page>=pages) go(Math.max(0,pages-1))
  },[page,pages])

  async function perform(run:()=>Promise<void>) {
    if (busy) return
    setBusy(true); warn(''); setDownloadFailed(false)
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
  function filterRows(next:SshConfigFilter, onlyWarnings:boolean) {
    setFilter(next)
    setWarningsOnly(onlyWarnings)
    setDownloadFailed(false)
    go(0)
  }
  function order(next:SshConfigSort) {
    setSort(next)
    setDownloadFailed(false)
    go(0)
  }
  function download() {
    if (disabled) return
    try {
      const blob = new Blob(['\uFEFF',sshConfigCsv(matches)],{type:'text/csv;charset=utf-8'})
      const link = document.createElement('a')
      const url = URL.createObjectURL(blob)
      try {
        link.href = url
        link.download = sshConfigFileName(new Date())
        document.body.append(link)
        link.click()
        setDownloadFailed(false)
      } finally {
        link.remove()
        window.setTimeout(()=>URL.revokeObjectURL(url),1000)
      }
    } catch { setDownloadFailed(true) }
  }

  return <Modal title="导入 OpenSSH 配置" className="ssh-config" close={cancel}>
    <div className="ssh-import-intro">
      {api.preview && <span className="demo">演示样例 · 仅本页内存</span>}
      仅添加新连接，私钥只保存路径。新连接未固定指纹，MCP 默认关闭。
      <span className="ssh-warn">CSV 含明文主机和用户名，请妥善保管。</span>
    </div>
    <div className="container-summary" role="group" aria-label="完整预览汇总" style={{marginTop:0}}>
      <span>预览 <b>{counts.all}</b> 行</span>
      <span>可导入 <b>{count}</b> 行</span>
      <span>跳过 <b>{counts.skipped}</b> 行（冲突 {counts.conflict}，其他受阻 {counts.blocked}，未勾选 {counts.unselected}）</span>
      <span>含警告 <b>{counts.warned}</b> 行</span>
    </div>
    <div className="process-tools" style={{justifyContent:'flex-start',columnGap:12}}>
      <label className="check">预览状态
        <select value={filter} onChange={e=>filterRows(e.target.value as SshConfigFilter,warningsOnly)}>
          {Object.entries(sshConfigFilters).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="check"><input type="checkbox" checked={warningsOnly}
        onChange={e=>filterRows(filter,e.target.checked)}/>只看含警告的行</label>
      <span role="status">匹配 {matches.length} 行</span>
      {(filter!=='all' || warningsOnly) && <small>筛选仅影响列表和导出</small>}
      <span className="grow"/>
      <button type="button" disabled={disabled} onClick={download} title="按当前列表顺序导出所有匹配行，含其他页">
        <Icon name="download" size={14}/>导出匹配行 CSV
      </button>
    </div>
    <div className="ssh-import-tools" style={{flexWrap:'wrap'}}>
      <label className="check"><input type="checkbox" checked={all} disabled={busy || !rows.length}
        ref={el=>{if (el) el.indeterminate = count>0 && !all}} onChange={()=>select(rename,'all')}/>全选（含隐藏行）</label>
      <span className="grow"/>
      <div className="process-tools" role="group" aria-label="OpenSSH 预览排序" style={{margin:0,fontSize:12}}>
        排序
        <button type="button" aria-pressed={sort===null} disabled={disabled} title="恢复预览原序，保留筛选"
          onClick={()=>order(null)}>原序</button>
        {columns.map(column=>{
          const {label,hint} = sshConfigColumns[column]
          const active = sort?.column===column
          const next = nextSort(sort,column)
          return <button type="button" key={column} data-sort={column} aria-pressed={active} disabled={disabled}
            aria-label={label+(active ? (sort.descending?'降序':'升序') : '')}
            title={'按'+label+(next.descending?'降序':'升序')+'排列。'+hint}
            onClick={()=>order(next)}>{label}{active && (sort.descending?' ↓':' ↑')}</button>
        })}
      </div>
      <span className="grow"/>
      <label className="check" htmlFor="ssh-conflicts">同名或同一登录目标
        <select id="ssh-conflicts" disabled={busy} value={rename?'rename':'skip'} onChange={e=>select(e.target.value==='rename')}>
          <option value="skip">跳过冲突</option>
          <option value="rename">自动重命名</option>
        </select>
      </label>
    </div>
    <div className="ssh-import-list" ref={list} aria-busy={busy}>
      {warnings.length>0 && <details open={warnings.length<=5}>
        <summary>文件提示（{warnings.length}）</summary>
        {warnings.map((text,i)=><div key={i}>{text}</div>)}
      </details>}
      {rows.length===0 ? <div className="hint">未找到可导入的 Host 连接。</div> :
        !matches.length ? <div className="hint">没有匹配的预览行，请调整筛选。</div> :
        <table aria-label="OpenSSH 导入预览">
          <thead><tr>
            <th aria-sort={direction('name')}>名称</th><th aria-sort={direction('host')}>地址</th>
            <th>端口</th><th>用户名</th><th>跳板机</th>
          </tr></thead>
          {matches.slice(start,start+pageSize).map(({row,index,status})=>{
            const checked = status==='ready'
            return <tbody key={row.line} className={checked?'chosen':''}>
              <tr>
                <td><label className="check">
                  <input type="checkbox" disabled={busy || !!row.blocked} checked={checked}
                    aria-label={'选择 '+row.name} onChange={()=>select(rename,index)}/>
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
    {downloadFailed && <div className="warning" role="alert">无法发起 CSV 下载，请检查下载设置。</div>}
    {error && <div className="warning" role="alert">{error}</div>}
    <footer style={{flexWrap:'wrap'}}>
      <output aria-live="polite">已选 {count} 条，跳过 {total-count} 条（按 Host 块）</output>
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
