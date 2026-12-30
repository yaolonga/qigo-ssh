import type { Snippet, SnippetDraft } from './api'

import { commandLimit, unsafeLine, utf8Length } from './commandText'

type SnippetText = Omit<SnippetDraft,'id'>

// Keep in sync with ops-ssh/store/snippets.rs. Reject instead of sanitizing shell input.
export function snippetError({ name, command, description }: SnippetText) {
  if (!name.trim() || !command.trim()) return '片段名称和命令不能为空'
  if (utf8Length(name) > 128 || utf8Length(command) > commandLimit || utf8Length(description) > 1024) {
    return '名称、命令、说明分别限 128、4096、1024 个 UTF-8 字节'
  }
  if ([name,command,description].some(unsafeLine)) {
    return '片段不能包含换行、控制字符或双向文本控制符'
  }
}

const format = 'harbor-snippets'
const version = 1
const byteLimit = 2 * 1024 * 1024
// Even a compact local record with UUID and timestamp needs over 100 bytes.
// Leave room for every personal snippet in a valid 2 MiB store.
export const snippetLimit = 21_000

export function serializeSnippets(rows:readonly SnippetText[]) {
  const snippets = rows.map(({name,command,description})=>({name,command,description}))
  return JSON.stringify({format,version,snippets})
}

type ImportRow =
  | { kind:'invalid'; reason:string }
  | { kind:'skipped'; name:string }
  | { kind:'ready'; snippet:SnippetText }

export type SnippetPreview = { rows:ImportRow[]; ready:number; skipped:number; invalid:number }

function isObject(value:unknown): value is Record<string,unknown> {
  return typeof value==='object' && value!==null && !Array.isArray(value)
}

// JSON.parse has already checked the syntax but collapses duplicate keys.
// Count original members at the two v1 object levels, skipping quoted text.
function fieldCounts(text:string) {
  const rows:number[] = []
  let root = 0, index = 0, depth = 0, quoted = false
  for (let i=0;i<text.length;i++) {
    const c = text[i]
    if (c==='"') quoted = !quoted
    else if (quoted) {
      if (c==='\\') i++
    } else if (c==='{' || c==='[') depth++
    else if (c==='}' || c===']') depth--
    else if (c===',' && depth===2) index++
    else if (c===':' && depth===1) root++
    else if (c===':' && depth===3) rows[index] = (rows[index] ?? 0)+1
  }
  return {root,rows}
}

function checkRow(value:unknown, fields:number, names:Set<string>):ImportRow {
  if (!isObject(value)) return {kind:'invalid',reason:'应为片段对象'}
  const count = Object.keys(value).length
  if (fields>count) return {kind:'invalid',reason:'片段包含重复字段'}
  const {name,command,description} = value
  if (count!==3 || typeof name!=='string' ||
      typeof command!=='string' || typeof description!=='string') {
    return {kind:'invalid',reason:'仅允许 name、command、description 三个字符串字段'}
  }
  const snippet = {name,command,description}
  const reason = snippetError(snippet)
  if (reason) return {kind:'invalid',reason}
  const key = name.trim()
  if (names.has(key)) return {kind:'skipped',name}
  names.add(key)
  return {kind:'ready',snippet}
}

function checkSize(bytes:number) {
  if (bytes>byteLimit) throw Error('片段文件不能超过 2 MiB')
}

export function previewSnippets(bytes:ArrayBuffer, existing:readonly Pick<Snippet,'name'>[]):SnippetPreview {
  checkSize(bytes.byteLength)
  let text:string
  let data:unknown
  try {
    text = new TextDecoder('utf-8',{fatal:true}).decode(bytes)
    data = JSON.parse(text)
  } catch {
    throw Error('请选择有效的 UTF-8 JSON 文件')
  }
  if (!isObject(data) || data.format!==format) throw Error('请选择 harbor-snippets 格式的文件')
  if (data.version!==version) throw Error('仅支持版本 1 的片段文件')
  if (Object.keys(data).length!==3 || !Array.isArray(data.snippets)) {
    throw Error('文件只能包含 format、version 和 snippets 数组')
  }
  if (data.snippets.length>snippetLimit) throw Error(`每次最多导入 ${snippetLimit} 条片段`)
  const fields = fieldCounts(text)
  if (fields.root>3) throw Error('片段文件包含重复字段')
  const names = new Set(existing.map(row=>row.name.trim()))
  const rows = data.snippets.map((value,i)=>checkRow(value,fields.rows[i] ?? 0,names))
  const ready = rows.filter(row=>row.kind==='ready').length
  const skipped = rows.filter(row=>row.kind==='skipped').length
  return {rows,ready,skipped,invalid:rows.length-ready-skipped}
}

export async function readSnippetFile(file:Blob, existing:readonly Pick<Snippet,'name'>[]) {
  checkSize(file.size)
  let bytes:ArrayBuffer
  try { bytes = await file.arrayBuffer() }
  catch { throw Error('无法读取片段文件，请重新选择') }
  return previewSnippets(bytes,existing)
}

// Only create new records. IPC errors may include input, so report failures by row.
export async function saveSnippetImport(preview:SnippetPreview, save:(draft:SnippetDraft)=>Promise<Snippet>,
  progress:(completed:number)=>void, signal?:AbortSignal) {
  const saved:Snippet[] = []
  const failed = new Set<number>()
  for (const [index,row] of preview.rows.entries()) {
    if (row.kind!=='ready') continue
    // A save already in flight can still succeed. Stop only between calls.
    if (signal?.aborted) return {saved,failed,stoppedAt:index}
    try { saved.push(await save({...row.snippet,id:''})) }
    catch { failed.add(index) }
    progress(saved.length+failed.size)
  }
  return {saved,failed}
}

export const examples = [
  { icon:'disk', name:'磁盘空间', command:'df -h', description:'查看各文件系统的容量和使用率' },
  { icon:'memory', name:'内存用量', command:'free -m', description:'按 MiB 查看内存和交换空间' },
  { icon:'pulse', name:'系统负载', command:'uptime', description:'查看运行时长和平均负载' },
  { icon:'globe', name:'监听端口', command:'ss -lntu', description:'查看 TCP 和 UDP 监听端口' },
] as const
