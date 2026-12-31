import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { address, fingerprintTarget, normalizeFingerprint, pinned, routeFor, type Backend, type Profile } from './api'
import { Modal } from './Dialogs'
import { fingerprintCsv, fingerprintFileName, fingerprintFilters, fingerprintJson, fingerprintList,
  type FingerprintFilter, type FingerprintFormat } from './fingerprintList'
import { fingerprintColumns, nextFingerprintSort, sortFingerprints, type FingerprintColumn, type FingerprintSort } from './fingerprintSort'
import { filterFingerprintSummary, fingerprintSummary } from './fingerprintSummary'
import { Button, Icon } from './Icon'

const columns = Object.keys(fingerprintColumns) as FingerprintColumn[]
const states = ['pinned','missing','invalid'] as const
const allConnections = {viaJump:false,attention:false}

type Step =
  | { kind:'paste' | 'reset'; profile:Profile }
  | { kind:'import'; profile:Profile; pin:string }

function Identity({profile:p}:{profile:Profile}) {
  return <div className="pin-identity" style={{flexBasis:150}}><strong>{p.name}</strong><span>{address(p)}</span></div>
}

function Hops({profile,index}:{profile:Profile; index:Map<string,Profile>}) {
  if (!profile.jumpProfileId) return null
  const path = routeFor(profile,index).slice(0,-1)
  return <ol className="pin-hops" aria-label="跳板链">
    {path.map((hop,i)=><li key={hop.id} title={address(hop)}>
      第 {i+1} 跳 · {hop.name}
      <span className={pinned(hop)?'success':'pin-missing'}>{pinned(hop)?'已固定':hop.fingerprint == null?'未固定':'格式异常'}</span>
    </li>)}
  </ol>
}

export function Fingerprints({api,index,inUse,update,close}:{
  api:Backend; index:Map<string,Profile>; inUse:Set<string>; update:(profiles:Profile[])=>void; close:()=>void
}) {
  const [step,setStep] = useState<Step>()
  const [query,search] = useState('')
  const [filter,select] = useState<FingerprintFilter>('all')
  const [scope,setScope] = useState(allConnections)
  const [sort,setSort] = useState<FingerprintSort>(null)
  const [draft,setDraft] = useState('')
  const [verified,verify] = useState(false)
  const [busy,wait] = useState(true)
  const [readError,setReadError] = useState('')
  const [error,warn] = useState('')
  const [notice,announce] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const scroll = useRef(0)

  const rows = useMemo(()=>readError ? [] : Array.from(index.values(),profile=>({
    profile,address:address(profile),fixed:pinned(profile),
  })),[index,readError])
  const {counts,percent,viaJump,attention} = useMemo(()=>fingerprintSummary(rows),[rows])
  const corrupt = counts.invalid > 0
  const {matches:filtered} = useMemo(()=>fingerprintList(rows,query,filter),[rows,query,filter])
  const matches = useMemo(()=>sortFingerprints(filterFingerprintSummary(filtered,scope),sort),[filtered,scope,sort])

  useLayoutEffect(()=>{
    if (list.current) list.current.scrollTop = scroll.current
  },[step])
  useLayoutEffect(()=>{ list.current?.scrollTo(0,0) },[query,filter,scope,sort])

  function clearFilters() {
    search(''); select('all'); setScope(allConnections)
  }

  function change(next?:Step) {
    if (busy || (next && corrupt)) return
    if (list.current) scroll.current = list.current.scrollTop
    setStep(next); warn(''); announce(''); verify(false); setDraft('')
  }
  const back = () => change()

  const refresh = useCallback(async()=>{
    wait(true); warn(''); announce('')
    try {
      update(await api.invoke('list_servers',undefined))
      setReadError('')
    } catch (e) { setReadError(String(e)) }
    finally { wait(false) }
  },[api,update])
  useEffect(()=>{ void refresh() },[refresh])

  async function copy(p:Profile) {
    if (!p.fingerprint || !pinned(p)) return
    warn(''); announce('')
    if (api.preview) { announce('演示模式 · 已模拟复制指纹，未写入系统剪贴板。'); return }
    try {
      await navigator.clipboard.writeText(p.fingerprint)
      announce('已复制「' + p.name + '」的主机指纹。')
    } catch { warn('无法写入剪贴板，请选中指纹手动复制。') }
  }

  function review(profile:Profile) {
    warn(''); announce('')
    try {
      const pin = normalizeFingerprint(draft)
      if (profile.fingerprint === pin) {
        back(); announce('「' + profile.name + '」的指纹相同，未作更改。')
      } else if (profile.fingerprint != null) {
        warn('与已固定指纹不同。请先独立核实密钥轮换，再重置原指纹。')
      } else change({kind:'import',profile,pin})
    } catch (e) { warn(e instanceof Error ? e.message : String(e)) }
  }

  async function confirm() {
    if (!step || step.kind === 'paste' || busy || corrupt || (step.kind === 'import' && !verified)) return
    const target = fingerprintTarget(step.profile)
    wait(true); warn('')
    try {
      const profiles = step.kind === 'import'
        ? await api.invoke('import_fingerprint',{target,fingerprint:step.pin})
        : await api.invoke('reset_fingerprint',{target})
      update(profiles)
      setStep(undefined)
      announce('「' + target.name + '」指纹已' + (step.kind === 'reset'?'重置':'导入') + '，未发起连接。')
    } catch (e) { warn(String(e)) }
    finally { wait(false) }
  }

  const warning = <>
    {corrupt && <div className="warning" role="alert">servers.json 中有无效指纹，已暂停所有导入和重置。请备份并修复原文件后刷新。</div>}
    {error && <div className="warning" role="alert">{error}</div>}
  </>
  if (step?.kind === 'paste') return <Modal key="paste" title="手动导入主机指纹" className="pin-dialog" close={back}>
    <Identity profile={step.profile}/>
    <p>仅粘贴经独立可信渠道核实的 OpenSSH 指纹。允许末尾一个 =，请勿包含空格、换行或公钥正文。</p>
    <label>SHA-256 指纹
      <textarea autoFocus autoComplete="off" autoCapitalize="off" spellCheck={false} rows={2} placeholder="SHA256:…"
        value={draft} onChange={e=>{setDraft(e.target.value);warn('')}}/>
    </label>
    {step.profile.fingerprint && <p>此连接已有固定指纹，只能比较。更换前需先重置。</p>}
    {warning}
    <footer><button onClick={back}>取消</button>
      <button className="primary" disabled={corrupt} onClick={()=>review(step.profile)}>核对指纹</button></footer>
  </Modal>

  if (step) {
    const reset = step.kind === 'reset'
    return <Modal key={step.kind} title={reset?'重置主机指纹':'确认导入主机指纹'} className="pin-dialog" close={back}>
      <Identity profile={step.profile}/>
      <code>{step.kind === 'import' ? step.pin : step.profile.fingerprint}</code>
      {reset ? <p>请先通过独立渠道确认主机密钥确已轮换。下次直连必须重新核对指纹。重新固定前，使用此主机的跳板连接、端口转发和 MCP 访问都会被拒绝。</p>
        : <p>导入后会按上方指纹核验主机，指纹不符将拒绝连接。请逐字符核实主机地址和指纹。</p>}
      <p>将撤销此连接及所有下游连接的 MCP 授权。不会自动连接或接受其他指纹。</p>
      {!reset && <label className="check"><input type="checkbox" checked={verified} onChange={e=>verify(e.target.checked)}/>
        我已通过独立可信渠道核实此指纹</label>}
      {warning}
      <footer><button autoFocus disabled={busy} onClick={back}>取消</button>
        <button className={reset?'remove':'primary'} disabled={busy || corrupt || (!reset && !verified)}
          onClick={()=>void confirm()}>{reset?'确认重置':'确认导入'}</button></footer>
    </Modal>
  }

  const matchesReady = !busy && matches.length > 0

  function download(format:FingerprintFormat) {
    if (!matchesReady) return
    warn(''); announce('')
    try {
      const csv = format === 'csv'
      const file = new Blob([csv ? fingerprintCsv(matches) : fingerprintJson(matches)],{
        type:csv ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8',
      })
      const link = document.createElement('a')
      const url = URL.createObjectURL(file)
      try {
        link.href = url
        link.download = fingerprintFileName(format,new Date())
        document.body.append(link)
        link.click()
      } finally {
        link.remove()
        window.setTimeout(()=>URL.revokeObjectURL(url),1000)
      }
    } catch { warn('无法启动指纹下载，请检查浏览器下载设置。') }
  }

  return <Modal key="list" title="主机指纹" className="pin-panel" close={()=>{if (!busy) close()}}>
    {!readError && (!busy || counts.all>0) &&
      <div className="disk-summary" role="group" aria-label="全部连接的指纹状态汇总"
        style={{margin:'0 0 8px',fontSize:12,gap:'4px 8px'}}>
        <strong>全部 {counts.all} 条</strong>
        {states.map(state=><span key={state}>{fingerprintFilters[state]} {counts[state]}（{percent[state]}%）</span>)}
        <div style={{flexWrap:'wrap'}}>
          <button type="button" aria-pressed={scope.viaJump} title="只看配置了跳板的连接"
            onClick={()=>setScope({...scope,viaJump:!scope.viaJump})}>经跳板 {viaJump}</button>
          <button type="button" aria-pressed={scope.attention} title="只看自身指纹未固定或格式异常的连接"
            onClick={()=>setScope({...scope,attention:!scope.attention})}>未固定或异常 {attention}</button>
        </div>
      </div>}
    <div className="snippet-tools audit-tools" style={{flexWrap:'wrap',margin:0,gap:8}}>
      <div className="search" style={{flexBasis:240}}><Icon name="search"/>
        <input type="search" aria-label="搜索指纹列表" placeholder="搜索连接、用户名、地址或指纹片段"
          autoComplete="off" spellCheck={false} value={query} onChange={e=>search(e.target.value)}/>
      </div>
      <div className="fields">
        <select aria-label="筛选指纹状态" value={filter} onChange={e=>select(e.target.value as FingerprintFilter)}>
          {Object.entries(fingerprintFilters).map(([key,label])=>
            <option key={key} value={key}>{label} ({counts[key as FingerprintFilter]})</option>)}
        </select>
        <Button icon="refresh" label="刷新指纹列表" disabled={busy} onClick={()=>void refresh()}/>
      </div>
    </div>
    <div className="process-tools" style={{margin:'8px 0 0'}}>
      <div style={{flexWrap:'wrap'}}>
        <span role="status">显示 {matches.length} / {counts.all} 条</span>
        {(query || filter !== 'all' || scope.viaJump || scope.attention) && <button onClick={clearFilters}>清除筛选</button>}
      </div>
      <div role="group" aria-label="主机指纹排序" style={{flexWrap:'wrap',fontSize:12}}>
        <button type="button" aria-pressed={!sort} disabled={!matchesReady} title="恢复连接原序"
          onClick={()=>setSort(null)}>原序</button>
        {columns.map(column=>{
          const label = fingerprintColumns[column]
          const active = sort?.column===column
          const next = nextFingerprintSort(sort,column)
          return <button type="button" key={column} data-sort={column} aria-pressed={active}
            disabled={!matchesReady} style={{paddingInline:6}}
            aria-label={label+(active ? (sort.descending?'，当前降序':'，当前升序') : '')}
            title={'按'+label+(next.descending?'降序':'升序')+'排列'+
              (column==='status'?'，升序依次为已固定、未固定、格式异常，未知状态始终排最后':'')}
            onClick={()=>setSort(next)}>{label}{active && (sort.descending?' ↓':' ↑')}</button>
        })}
      </div>
      <div role="group" aria-label="导出匹配的主机指纹" style={{flexWrap:'wrap'}}>
        <button disabled={!matchesReady} onClick={()=>download('json')}><Icon name="download" size={14}/>导出 JSON</button>
        <button disabled={!matchesReady} onClick={()=>download('csv')}><Icon name="download" size={14}/>导出 CSV</button>
      </div>
    </div>
    <p role="status">{notice || (api.preview
      ? '演示模式 · 刷新页面后还原，导出会下载模拟数据。'
      : '仅显示本地保存的 SHA-256 指纹。请通过独立可信渠道核实变更。导出文件为明文。')}</p>
    {readError && <div className="warning" role="alert">{readError}</div>}
    {warning}
    <div className="pin-list" ref={list}>
      {!matches.length && !readError && <div className="hint">
        {busy?'正在读取指纹…':counts.all?'没有匹配的连接，请调整或清除筛选。':'尚未添加服务器'}
      </div>}
      {matches.map(({profile:p,fixed})=>{
        const locked = busy || inUse.has(p.id) || corrupt
        return <article key={p.id} className="pin-row" aria-label={p.name}>
          <div className="pin-head" style={{flexWrap:'wrap'}}>
            <Identity profile={p}/>
            {inUse.has(p.id) && <small>请先断开会话或停止转发</small>}
            <div className="fields">
              <button className="pin-import" disabled={locked} onClick={()=>change({kind:'paste',profile:p})}>
                <Icon name="upload" size={14}/>导入</button>
              {fixed && <button className="danger" disabled={locked} onClick={()=>change({kind:'reset',profile:p})}>重置</button>}
            </div>
          </div>
          {fixed ? <div className="pin-value">
            <Icon name="shield" size={15}/><code>{p.fingerprint}</code>
            <Button label={'复制「'+p.name+'」的指纹'} icon="copy" onClick={()=>void copy(p)}/>
          </div> : <div className="pin-missing">{p.fingerprint == null?'未固定，首次连接时确认':'指纹格式异常'}</div>}
          <Hops profile={p} index={index}/>
        </article>
      })}
    </div>
  </Modal>
}
