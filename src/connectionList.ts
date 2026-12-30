import type { Profile } from './api'

export const groupLabel = (group:string) => group === '未分组' ? '未分组（自定义）' : group || '未分组'

// Same stable order as Store::desktop_profiles, also applied after local updates.
export function sortServers(servers:Profile[]) {
  return [...servers].sort((a,b)=>{
    const priority = Number(!!b.favorite)-Number(!!a.favorite) || (b.lastUsedAt ?? -1)-(a.lastUsedAt ?? -1)
    if (priority) return priority
    const left = a.name.toLowerCase(), right = b.name.toLowerCase()
    return left < right ? -1 : left > right ? 1 : 0
  })
}

// A group may recur in the global ranking. All its runs share one fold state.
export function serverSections(rows:Profile[],collapsed:Set<string>) {
  const counts = new Map<string,number>()
  const sections:{name:string; profiles:Profile[]; continued:boolean}[] = []
  for (const p of rows) {
    const name = p.group ?? ''
    const count = counts.get(name) ?? 0
    counts.set(name,count+1)
    if (count && collapsed.has(name)) continue
    if (sections.at(-1)?.name!==name) sections.push({name,profiles:[],continued:count>0})
    sections.at(-1)!.profiles.push(p)
  }
  return sections.map(section=>({...section,total:counts.get(section.name)!}))
}

function matches(field:string,word:string) {
  if (field.includes(word)) return true
  // Abbreviated Latin names such as "db01" for "Database 01". Keep Chinese
  // terms and numeric address fragments contiguous.
  if (!/^[a-z][a-z0-9]*$/.test(word)) return false
  let next = 0
  for (const letter of word) {
    const at = field.indexOf(letter,next)
    if (at===-1) return false
    next = at+1
  }
  return true
}

export function quickMatches(rows:Profile[],query:string) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return rows
  return rows.filter(p=>{
    const host = p.host.includes(':') ? '['+p.host+']' : p.host
    const fields = [p.name,p.username,host,groupLabel(p.group),...(p.tags ?? [])]
      .map(value=>value.toLowerCase())
    const address = (p.username+'@'+host+':'+p.port).toLowerCase()
    return words.every(word=>address.includes(word) || fields.some(field=>matches(field,word)))
  })
}

export function relativeTime(timestamp:number|null|undefined,now:number) {
  if (timestamp==null || !Number.isFinite(timestamp)) return '从未使用'
  const minutes = Math.floor((now-timestamp)/60000)
  if (minutes<1) return '刚刚'
  if (minutes<60) return minutes+' 分钟前'
  if (minutes<1440) return Math.floor(minutes/60)+' 小时前'
  return Math.floor(minutes/1440)+' 天前'
}
