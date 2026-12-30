import type { WslContainer, WslDistro } from './api'

export function selectedDistro(rows:readonly WslDistro[], current:string) {
  return rows.find(row=>row.name===current) ?? rows.find(row=>row.isDefault) ?? rows[0]
}

// Querying Docker also starts a stopped WSL distribution. Unknown locales
// need an explicit click just like a stopped distribution.
export function distroState(state:string) {
  switch (state.trim().toLowerCase()) {
    case 'running': case '正在运行': case '运行中': case '正在執行': case '執行中': return 'running'
    case 'stopped': case '已停止': case '停止': return 'stopped'
    default: return 'unknown'
  }
}

const states = new Map([
  ['running','运行中'],['paused','已暂停'],['restarting','重启中'],['exited','已退出'],
  ['created','已创建'],['removing','移除中'],['dead','已失效'],
])

export function containerState(state:string) {
  return states.get(state) ?? state
}

const names = new Intl.Collator('en',{numeric:true,sensitivity:'base'})

export function matchingContainers(rows:readonly WslContainer[], query:string) {
  const needle = query.trim().toLowerCase()
  return rows.filter(row=>!needle || [
    row.name,row.image,row.ports,row.id,row.state,row.status,containerState(row.state),
  ].some(text=>text.toLowerCase().includes(needle))).sort((a,b)=>
    Number(b.state==='running')-Number(a.state==='running') ||
    names.compare(a.name,b.name) || a.id.localeCompare(b.id))
}

// Plain text only. Keep line breaks and tabs, remove ANSI colors and make
// non-printing controls visible instead of applying them to following text.
export function logText(raw:string) {
  return raw.replace(/\r\n?/g,'\n').replace(/\x1b\[[0-9;:]*m/g,'')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'�')
}
