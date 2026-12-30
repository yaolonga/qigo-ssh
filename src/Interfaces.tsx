import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon } from './Icon'
import { SnapshotTime, useSessionSnapshot, type SnapshotProps } from './SessionSnapshot'
import { interfaceList } from './interfaceList'

export function Interfaces(props:SnapshotProps) {
  const {snapshot,busy,error,refresh} = useSessionSnapshot(props,'list_interfaces')
  const [query,search] = useState('')
  const list = useRef<HTMLUListElement>(null)
  const {counts,matches} = useMemo(()=>interfaceList(snapshot?.rows ?? [],query),[snapshot,query])
  useEffect(()=>{ list.current?.scrollTo(0,0) },[query,snapshot])
  if (!props.visible) return null
  return <section className="interfaces" aria-label="网络接口" aria-busy={busy}>
    <div className="metric-heading">
      <Icon name="globe" size={17}/><h2>网络接口</h2><small>只读</small>
      <span className="grow"/>
      <Button label="刷新网络接口" icon="refresh" disabled={busy} onClick={()=>void refresh()}/>
    </div>
    {error && <div className="warning" role="alert">查询失败，{error}{snapshot && '。仍显示上次结果。'}</div>}
    {!snapshot && busy && <div className="hint">正在读取网络接口…</div>}
    {snapshot && <>
      <div className="interface-counts">
        <div><b>{counts.all}</b>全部接口</div>
        <div title="按接口的 UP 标志计数，与链路状态分开"><b>{counts.up}</b>已启用 UP</div>
      </div>
      <label className="search">
        <Icon name="search"/>
        <input type="search" aria-label="搜索接口名或地址" placeholder="搜索接口名、IP 或 MAC"
          autoComplete="off" spellCheck={false} maxLength={64} value={query} onChange={e=>search(e.target.value)}/>
      </label>
      <div className="interface-summary">
        <span role="status">显示 {matches.length} / {counts.all}</span>
        <span>IP / MAC 仅存内存，请勿外发</span>
      </div>
      <ul className="interface-list" ref={list} aria-label="网络接口列表" tabIndex={0}>
        {!matches.length && <li className="hint">{counts.all?'没有匹配的网络接口':'暂无网络接口'}</li>}
        {matches.map(row=><li key={row.name} className="interface-row">
          <div>
            <strong><bdi>{row.name}</bdi></strong>
            <span className={row.up?'up':'down'}>{row.up?'已启用 UP':'已停用 DOWN'}</span>
          </div>
          <dl>
            <dt>链路</dt><dd>{row.operState}</dd>
            <dt>MAC</dt><dd>{row.mac ?? '—'}</dd>
            {row.ipv4.length>0 && <><dt>IPv4</dt><dd>{row.ipv4.map((ip,i)=><code key={i}>{ip}</code>)}</dd></>}
            {row.ipv6.length>0 && <><dt>IPv6</dt><dd>{row.ipv6.map((ip,i)=><code key={i}>{ip}</code>)}</dd></>}
            {!row.ipv4.length && !row.ipv6.length && <><dt>IP</dt><dd>无地址</dd></>}
          </dl>
        </li>)}
      </ul>
      <SnapshotTime time={snapshot.time} busy={busy}/>
    </>}
  </section>
}
