import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { address, hopLabel, loginChanged, type Backend, type Profile, type Ticket } from './api'
import { Button, Icon } from './Icon'
import { validateProfile, type ProfileIssue } from './profileValidation'

export function Modal({ title, children, close, className }: {
  title:string; children:ReactNode; close:()=>void; className?:string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() },[])
  return <dialog ref={ref} className={className} onCancel={e => { e.preventDefault(); close() }}>
    <header><h2>{title}</h2><Button label="关闭" icon="close" onClick={close}/></header>{children}
  </dialog>
}

const fieldLabels = {name:'连接名称',host:'主机地址',port:'端口',username:'用户名',group:'分组',tags:'标签'}

function ProfileInput({ field, issues, ...props }:ComponentProps<'input'> & {
  field:ProfileIssue['field']; issues:ProfileIssue[]
}) {
  const hintId = useId()
  const label = fieldLabels[field]
  const issue = issues.find(item=>item.field === field)?.message
  return <label style={{minWidth:0}}>{label}
    <input {...props} aria-label={label} aria-invalid={!!issue} aria-describedby={issue ? hintId : undefined}/>
    {issue && <span id={hintId} className="warning" style={{display:'block',textAlign:'left',marginTop:4,padding:'3px 5px'}}>
      {issue}
    </span>}
  </label>
}

export function Editor({ api, original, servers, close, done }: {
  api:Backend; original:Profile; servers:Profile[]; close:()=>void; done:(p:Profile, revoke:boolean)=>void
}) {
  const [p,set] = useState(original)
  const [tagText,setTagText] = useState(original.tags?.join(', ') ?? '')
  const [err,error] = useState('')
  const [busy,wait] = useState(false)
  const patch = (v:Partial<Profile>) => set(old => ({ ...old, ...v }))
  const moved = !!original.id && (original.host !== p.host.trim() || original.port !== p.port)
  const revoke = loginChanged(original,p)
  const {issues} = validateProfile(p,tagText)
  const reasonId = useId()
  const reason = issues.length ? `请先检查${issues.map(issue=>fieldLabels[issue.field]).join('、')}，再保存连接。` : undefined
  async function save() {
    const {profile} = validateProfile(p,tagText)
    if (!profile || busy) return
    wait(true); error('')
    try {
      if (moved) profile.fingerprint = null
      if (revoke) profile.mcp = false
      done(await api.invoke('save_server',{profile}),revoke)
    } catch (e) { error(String(e)); wait(false) }
  }
  return <Modal title={p.id ? '编辑连接' : '新建连接'} close={close}>
    <form onSubmit={e => { e.preventDefault(); void save() }}>
      <ProfileInput field="name" issues={issues} autoFocus required
        value={p.name} onChange={e=>patch({name:e.target.value})} placeholder="例如 Web Production"/>
      <div className="fields" style={{alignItems:'flex-start'}}>
        <ProfileInput field="host" issues={issues} required value={p.host}
          placeholder="IP 地址或域名" onChange={e=>patch({host:e.target.value})}/>
        <ProfileInput field="port" issues={issues} type="number" required min={1} max={65535} step={1}
          value={Number.isFinite(p.port) ? p.port : ''} onChange={e=>patch({port:e.target.valueAsNumber})}/>
      </div>
      <div className="profile-labels">
        <ProfileInput field="username" issues={issues} required autoComplete="off"
          value={p.username} onChange={e=>patch({username:e.target.value})}/>
        <label>跳板机<select aria-label="跳板机" value={p.jumpProfileId ?? ''} onChange={e=>patch({jumpProfileId:e.target.value || null})}>
          <option value="">不使用跳板机</option>
          {servers.filter(s=>s.id !== p.id).map(s=><option key={s.id} value={s.id}>{s.name} · {address(s)}</option>)}
        </select></label>
      </div>
      {p.jumpProfileId && <p className="jump-hint">目标和每台跳板机都须先固定指纹。可先直连核对，或在「主机指纹」导入已核实的指纹。</p>}
      <div className="profile-labels">
        <ProfileInput field="group" issues={issues} value={p.group ?? ''}
          placeholder="未分组" onChange={e=>patch({group:e.target.value})}/>
        <ProfileInput field="tags" issues={issues} value={tagText}
          placeholder="逗号分隔，最多 16 个" onChange={e=>setTagText(e.target.value)}/>
      </div>
      <label>认证方式</label>
      <div className="segmented">
        <button type="button" className={p.auth === 'password'?'selected':''} onClick={()=>patch({auth:'password',keyPath:null,mcp:false})}>密码</button>
        <button type="button" className={p.auth === 'key'?'selected':''} onClick={()=>patch({auth:'key'})}>私钥</button>
      </div>
      {p.auth === 'password' ? <p><Icon name="lock"/> 连接时输入密码，不写入磁盘。系统钥匙串暂未启用。</p> :
        <>
          <label>私钥绝对路径</label>
          <div className="pick">
            <input required aria-label="私钥绝对路径" value={p.keyPath ?? ''} onChange={e=>patch({keyPath:e.target.value})}/>
            <Button label="选择私钥" icon="folder" onClick={()=>api.pickKey().then(path=>{if(path)patch({keyPath:path})}).catch(e=>error(String(e)))}/>
          </div>
          <label className="check"><input type="checkbox" disabled={revoke} checked={!revoke && p.mcp} onChange={e=>patch({mcp:e.target.checked})}/>允许 MCP 只读访问</label>
          {!revoke && <p>目标和所有跳板机须使用私钥并固定指纹。MCP 不会提示输入私钥口令。</p>}
        </>}
      {revoke && <p>地址、登录身份或跳板机已更改。保存后此连接及经它转发的连接将关闭 MCP，需重新授权。</p>}
      {api.preview && <p>演示模式 · 请勿填写实际连接信息</p>}
      {err && <div className="warning">{err}</div>}
      {reason && <p id={reasonId}>{reason}</p>}
      <footer>
        <button type="button" onClick={close}>取消</button>
        <button disabled={busy || issues.length > 0} aria-describedby={reason ? reasonId : undefined}
          title={reason} className="primary">保存连接</button>
      </footer>
    </form>
  </Modal>
}

export function Login({ profiles, actual, close, start, forwardName, preview }: {
  profiles:Profile[]; actual:string; forwardName?:string; close:()=>void; start:(ticket:Ticket)=>void; preview?:boolean
}) {
  const p = profiles[profiles.length - 1]
  const [trust,setTrust] = useState(!!p.fingerprint)
  return <Modal title={forwardName ? '启动端口转发' : '连接到 ' + p.name} close={close}>
    <form autoComplete="off" onSubmit={e=>{
      e.preventDefault()
      if (!trust) return
      if (preview) { start({fingerprint:actual,profiles,secrets:{}}); return }
      const fields = e.currentTarget.querySelectorAll<HTMLInputElement>('input[type=password]')
      const secrets = Object.fromEntries(profiles.map((hop,i)=>[hop.id,fields[i].value]).filter(([,v])=>v))
      fields.forEach(field=>{field.value = ''})
      start({fingerprint:actual,profiles,secrets})
    }}>
      {forwardName && <p>规则「{forwardName}」将通过「{p.name}」建立独立的 SSH 连接。</p>}
      {profiles.length === 1 && <p>{address(p)}</p>}
      {!p.fingerprint && <>
        <b>首次连接，请通过可信渠道核对主机指纹</b>
        <code>{actual}</code>
        <label className="check"><input type="checkbox" checked={trust} onChange={e=>setTrust(e.target.checked)}/>我已核对并信任此主机</label>
      </>}
      {!preview && profiles.map((hop,i)=><div className="login-peer" key={hop.id}>
        {profiles.length > 1 && <><b>{hopLabel(hop,i,profiles.length)}</b><p>{address(hop)}</p></>}
        <label>{hop.auth === 'password' ? 'SSH 密码' : '私钥口令（可留空）'}
          <input type="password" name={hop === p ? 'secret' : 'jump-'+i} autoComplete="new-password" required={hop.auth === 'password'} />
        </label>
      </div>)}
      <p>{preview ? '演示模式 · 仅模拟核对，不需要登录凭据。' : '仅用于本次连接，不保存到本地。'}</p>
      <footer><button type="button" onClick={close}>取消</button><button className="primary" disabled={!trust}>{forwardName ? '启动转发' : '连接'}</button></footer>
    </form>
  </Modal>
}
