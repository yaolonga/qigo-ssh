import type { ContainerRow } from './api'
import {
  allContainerFilters, containerHealth, filterContainerHealth, type ContainerHealthFilter,
} from './containerHealth'
import { containerList } from './containerList'

export const mappingLabels = {all:'映射不限',mapped:'有映射',unmapped:'无映射'}
export type ContainerSummaryFilters = typeof allContainerFilters & {
  state:string | null
  repository:string | null
  mapping:keyof typeof mappingLabels
}
export const allSummaryFilters:ContainerSummaryFilters = {
  ...allContainerFilters,state:null,repository:null,mapping:'all',
}

// A null selection means all repositories. The empty key is a selectable
// bucket for missing names, dangling images and standalone image IDs.
export function imageRepository(image:unknown):string {
  if (typeof image!=='string') return ''
  const ref = image.trim()
  if (!ref || /[\s\p{Cc}\p{Bidi_Control}]/u.test(ref) ||
      /^(?:sha256:[\da-f]+|[\da-f]{12}|[\da-f]{64})$/i.test(ref)) return ''
  const [name,digest,extra] = ref.split('@')
  if (!name || digest==='' || extra!==undefined) return ''
  // Strip the digest first. Only a colon in the final path component
  // separates a tag, so registry ports and bracketed IPv6 survive.
  const slash = name.lastIndexOf('/')
  const colon = name.lastIndexOf(':')
  const repo = colon>slash ? name.slice(0,colon) : name
  if (colon===name.length-1 || repo.startsWith('/') || repo.includes('//') ||
      repo.length<=slash+1 || repo.slice(slash+1).includes(':') || repo==='<none>') return ''
  return repo
}

function validRange(start:string,end=start) {
  return Number(start)>0 && Number(start)<=Number(end) && Number(end)<=65535
}

// Docker lists both exposed and published ports. Count a container once
// when at least one comma-separated entry maps a host port to a target.
export function hasPortMapping(ports:unknown):boolean {
  if (typeof ports!=='string' || !ports.includes('->')) return false
  return ports.split(',').some(entry=>{
    const pair = /^(?:[^\s,>]+:)?(\d{1,5})(?:-(\d{1,5}))?\s*->\s*(\d{1,5})(?:-(\d{1,5}))?(?:\/(?:tcp|udp|sctp))?$/i.exec(entry.trim())
    return !!pair && validRange(pair[1],pair[2]) && validRange(pair[3],pair[4])
  })
}

// Keep valid rows intact, including the original image, status and ports
// used for search, sorting, display and the seven CSV columns.
function safeRow(row:ContainerRow):ContainerRow {
  const text = (value:unknown)=>typeof value==='string' ? value : ''
  const group = row?.group
  const validGroup = group==='running' || group==='stopped' || group==='other'
  if (validGroup && [row.id,row.name,row.image,row.state,row.status,row.createdAt,row.ports]
    .every(value=>typeof value==='string')) return row
  const state = text(row?.state)
  return {
    id:text(row?.id),name:text(row?.name),image:text(row?.image),state,
    status:text(row?.status),createdAt:text(row?.createdAt),ports:text(row?.ports),
    group:validGroup ? group : state==='running' ? 'running' : state==='exited' ? 'stopped' : 'other',
  }
}

type Combination = {state:string; health:ContainerHealthFilter; count:number}
export function healthOptionKey(state:string | null,health:ContainerHealthFilter) {
  return state===null ? health : JSON.stringify([state,health])
}

export function summarizeContainers(snapshot:readonly ContainerRow[]) {
  const rows = snapshot.map(safeRow)
  const empty = ()=>({all:0,healthy:0,unhealthy:0,starting:0,none:0,unknown:0})
  const groups = {all:empty(),running:empty(),stopped:empty(),other:empty()}
  const combinations = new Map<string,Combination>()
  const repositories = new Map<string,number>()
  const mappings = {all:rows.length,mapped:0,unmapped:0}
  for (const {group,state,status,image,ports} of rows) {
    const health = containerHealth(status)
    for (const bucket of [groups.all,groups[group]]) {
      bucket.all++
      bucket[health]++
    }
    const key = healthOptionKey(state,health)
    const pair = combinations.get(key)
    if (pair) pair.count++
    else combinations.set(key,{state,health,count:1})

    const repo = imageRepository(image)
    repositories.set(repo,(repositories.get(repo) ?? 0)+1)
    mappings[hasPortMapping(ports) ? 'mapped' : 'unmapped']++
  }
  return {rows,groups,combinations,mappings,repositories:new Map([...repositories].sort(
    ([a,n],[b,m])=>m-n || (a<b ? -1 : a>b ? 1 : 0),
  ))}
}

export function filterSummaryContainers(summary:ReturnType<typeof summarizeContainers>,filters:ContainerSummaryFilters) {
  const {query,group,health,state,repository,mapping} = filters
  const {counts,matches} = containerList(summary.rows,query,group)
  const byHealth = filterContainerHealth(matches,health)
  if (state===null && repository===null && mapping==='all') return {counts,matches:byHealth}
  return {counts,matches:byHealth.filter(row=>
    (state===null || row.state===state) &&
    (repository===null || imageRepository(row.image)===repository) &&
    (mapping==='all' || hasPortMapping(row.ports)===(mapping==='mapped'))
  )}
}
