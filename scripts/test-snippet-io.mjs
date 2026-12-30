import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'

// Vite resolves this extensionless import automatically. Node 22's ESM loader needs .ts.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./commandText'?'./commandText.ts':id,ctx) }"
))
const {previewSnippets,readSnippetFile,saveSnippetImport,serializeSnippets,snippetError,snippetLimit} =
  await import('../src/snippet.ts')

const bytes = text=>new TextEncoder().encode(text).buffer
const envelope = snippets=>({format:'harbor-snippets',version:1,snippets})
const preview = (snippets,existing=[])=>previewSnippets(bytes(JSON.stringify(envelope(snippets))),existing)
const row = (name='磁盘')=>({name,command:'  df -h  ',description:''})
const maxBytes = 2*1024*1024

test('round trip preserves order, Unicode, quoting and spaces, exporting only editable fields',()=>{
  const items = [
    {...row('  示例 🌊 '),command:'  echo "a\\b"  ',description:'  仅供演示  '},
    row('Disk'),
  ]
  const stored = items.map((item,i)=>Object.freeze({...item,id:String(i),updatedAt:i+1,
    password:'fixture',keyPath:'fixture',token:'fixture',extra:{value:'fixture'}}))
  const text = serializeSnippets(Object.freeze(stored))
  assert.deepEqual(JSON.parse(text),envelope(items))
  const plan = previewSnippets(bytes(text),[])
  assert.deepEqual(plan,{ready:2,skipped:0,invalid:0,rows:items.map(snippet=>({kind:'ready',snippet}))})
  assert.equal(serializeSnippets(plan.rows.map(r=>r.snippet)),text)
  assert.deepEqual(previewSnippets(bytes(serializeSnippets([])),[]),{rows:[],ready:0,skipped:0,invalid:0})
})

test('rejects the wrong format, storage arrays, unknown fields and non-array collections',()=>{
  for (const data of [null,1,'text',[],[row()],{}, {version:1,snippets:[]},
    {...envelope([]),format:'other'}, {...envelope([]),password:'fixture'},
    {...envelope([]),servers:[]},envelope({}),envelope(null),envelope('[]'),envelope(undefined)]) {
    assert.throws(()=>previewSnippets(bytes(JSON.stringify(data)),[]),/格式|只能包含/)
  }
})

test('requires version 1 as a number, without type coercion',()=>{
  for (const version of [undefined,null,true,'1',0,-1,1.5,2]) {
    assert.throws(()=>previewSnippets(bytes(JSON.stringify({...envelope([]),version})),[]),/版本/)
  }
})

test('duplicate envelope keys are fatal, duplicate row keys only invalidate that row',()=>{
  const raw = serializeSnippets([row()])
  for (const key of ['"version":2,','"snippets":[],','"format":"other",']) {
    assert.throws(()=>previewSnippets(bytes('{'+key+raw.slice(1)),[]),/重复/)
  }
  const duplicate = '{"name":"A","command":"x\\n","\\u0063ommand":"y","description":""}'
  const valid = {...row('A'),command:'echo "{a,b:[c]}" \\',description:' "command": ",]\\\\' }
  const items = [JSON.stringify({deep:[{},[1,2]]}),duplicate,JSON.stringify(valid)]
  const text = JSON.stringify(envelope([])).replace('[]','['+items.join(',')+']')
  const plan = previewSnippets(bytes(text),[])
  assert.deepEqual(plan.rows.map(r=>r.kind),['invalid','invalid','ready'])
  assert.match(plan.rows[1].reason,/重复/)
  assert.deepEqual(plan.rows[2].snippet,valid)
})

test('malformed JSON and invalid UTF-8 are rejected without echoing the input',async()=>{
  for (const text of ['','   ','{"fixture":',JSON.stringify(envelope([]))+'{}']) {
    assert.throws(()=>previewSnippets(bytes(text),[]),{message:'请选择有效的 UTF-8 JSON 文件'})
  }
  const [before,after] = JSON.stringify(envelope([row('replace-me')])).split('replace-me')
  const bad = new Blob([before,new Uint8Array([0xff]),after])
  await assert.rejects(readSnippetFile(bad,[]),/UTF-8 JSON/)
  await assert.rejects(readSnippetFile({size:10,async arrayBuffer(){throw Error('fixture')}},[]),
    {message:'无法读取片段文件，请重新选择'})
})

test('2 MiB includes the BOM, multibyte text and padding, with a guard before reading',async()=>{
  const text = '\ufeff'+serializeSnippets([row()])
  const full = new Blob([text,' '.repeat(maxBytes-bytes(text).byteLength)])
  assert.equal(full.size,maxBytes)
  assert.equal((await readSnippetFile(full,[])).ready,1)
  let read = false
  await assert.rejects(readSnippetFile({size:maxBytes+1,arrayBuffer(){read=true}},[]),/2 MiB/)
  assert.equal(read,false)
  const over = await new Blob([full,' ']).arrayBuffer()
  assert.throws(()=>previewSnippets(over,[]),/2 MiB/)
})

test('the row limit counts invalid and duplicate rows before filtering',()=>{
  const items = Array(snippetLimit).fill(null)
  items[0] = items[1] = row()
  const plan = preview(items)
  assert.equal(plan.ready,1)
  assert.equal(plan.skipped,1)
  assert.equal(plan.invalid,snippetLimit-2)
  assert.throws(()=>preview([...items,null]),/最多导入/)
})

test('applies the editor UTF-8 byte limits independently to name, command and description',()=>{
  const full = {name:'🌊'.repeat(32),command:'测'.repeat(1364)+'🌊',description:'🌊'.repeat(256)}
  assert.deepEqual(preview([full]).rows,[{kind:'ready',snippet:full}])
  for (const field of Object.keys(full)) {
    const over = {...full,[field]:full[field]+' '}
    const [entry] = preview([over]).rows
    assert.equal(entry.kind,'invalid')
    assert.equal(entry.reason,snippetError(over))
    assert.match(entry.reason,/UTF-8 字节/)
  }
  for (const blank of ['','   ','\u00a0\ufeff','　']) {
    assert.equal(preview([{...row(),name:blank},{...row(),command:blank}]).invalid,2)
  }
})

test('rejects line breaks, terminal controls, bidi controls and isolated surrogates in every field',()=>{
  for (const char of ['\n','\r','\r\n','\u2028','\u2029','\0','\t','\x1b','\x7f','\x85','\x9f',
    '\u061c','\u200e','\u200f','\u202a','\u202e','\u2066','\u2069','\ud800','\udfff']) {
    const bad = Object.keys(row()).map(key=>({...row(),[key]:'abc'+char+'def'}))
    const plan = preview(bad)
    assert.equal(plan.invalid,3)
    for (const entry of plan.rows) assert.match(entry.reason,/控制字符/)
  }
})

test('reports malformed entries individually and refuses metadata, credential and unknown fields',()=>{
  const bad = [null,[],false,'fixture',23,{}, {name:'test',command:'echo'},
    {...row(),command:null},{...row(),description:[]},{...row(),name:42},
    ...['id','updatedAt','password','privateKey','token','extra','__proto__'].map(k=>({...row(),[k]:'fixture'}))]
  const plan = preview([row('A'),...bad,row('B')])
  assert.equal(plan.ready,2)
  assert.equal(plan.invalid,bad.length)
  assert.equal(plan.skipped,0)
  assert.equal(plan.rows[0].snippet.name,'A')
  assert.equal(plan.rows.at(-1).snippet.name,'B')
  for (const entry of plan.rows.slice(1,-1)) {
    assert.equal(entry.kind,'invalid')
    assert.ok(entry.reason)
    assert.ok(!JSON.stringify(entry).includes('fixture'))
  }
})

test('local names and first valid occurrence win, trimming only for case-sensitive comparison',()=>{
  const existing = Object.freeze([Object.freeze(row(' A '))])
  const items = [row('A'),{...row('A'),command:'bad\nline'},row('a'),
    {...row('B'),command:''},row(' B '),{...row('B'),command:'other'}]
  const plan = preview(items,existing)
  assert.deepEqual(plan.rows.map(r=>r.kind),['skipped','invalid','ready','invalid','ready','skipped'])
  assert.deepEqual([plan.ready,plan.skipped,plan.invalid],[2,2,2])
  assert.deepEqual(plan.rows[4].snippet,row(' B '))
  assert.deepEqual(JSON.parse(serializeSnippets(items.slice(4))).snippets,items.slice(4))
})

test('saves in order with blank IDs, counts a middle failure by source index and continues',async()=>{
  const plan = preview([row('A'),null,row('A'),row('B'),row('C'),row('D')],[row('D')])
  const calls = [], progress = []
  let pending = 0, peak = 0
  const result = await saveSnippetImport(plan,async draft=>{
    calls.push(draft)
    peak = Math.max(peak,++pending)
    await new Promise(resolve=>setImmediate(resolve))
    pending--
    if (draft.name==='B') throw Error('fixture: rejected payload')
    return {...draft,id:'saved-'+draft.name,updatedAt:calls.length}
  },count=>progress.push(count))
  assert.equal(peak,1)
  assert.deepEqual(calls,['A','B','C'].map(name=>({...row(name),id:''})))
  assert.deepEqual(progress,[1,2,3])
  assert.deepEqual([...result.failed],[3])
  assert.deepEqual(result.saved.map(s=>s.id),['saved-A','saved-C'])
  assert.equal(result.failed.size+result.saved.length+plan.skipped+plan.invalid,plan.rows.length)
  assert.ok(!JSON.stringify(result).includes('fixture'))
})

test('no writes or progress for empty, invalid or skipped plans, all failures remain visible',async()=>{
  let calls = 0, completed = 0
  const save = ()=>{calls++; throw Error('fixture')}
  const progress = count=>{completed=count}
  for (const plan of [preview([]),preview([null,row()],[row()])]) {
    assert.deepEqual(await saveSnippetImport(plan,save,progress),{saved:[],failed:new Set()})
  }
  assert.equal(calls,0)
  assert.equal(completed,0)
  const result = await saveSnippetImport(preview([row('A'),row('B')]),save,progress)
  assert.deepEqual(result,{saved:[],failed:new Set([0,1])})
  assert.equal(completed,2)
})

test('stopping keeps the in-flight outcome, skips later writes and distinguishes unattempted rows',async()=>{
  const plan = preview([row('A'),row('B'),null,row('A'),row('C'),row('D')])
  const batch = new AbortController()
  const calls = [], progress = []
  const result = await saveSnippetImport(plan,async draft=>{
    calls.push(draft.name)
    if (draft.name==='A') throw Error('fixture')
    batch.abort()
    return {...draft,id:'saved',updatedAt:1}
  },count=>progress.push(count),batch.signal)
  assert.deepEqual(calls,['A','B'])
  assert.deepEqual(progress,[1,2])
  assert.deepEqual([...result.failed],[0])
  assert.equal(result.saved[0].name,'B')
  assert.equal(result.stoppedAt,4)
  assert.equal(plan.ready-result.saved.length-result.failed.size,2)
})
