import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { defaults, settingsError } from '../src/settings.ts'

// Resolve the same extensionless import as Vite when running Node 22 directly.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./settings'?'./settings.ts':id,ctx) }"
))
const { previewSettings, serializeSettings, settingsFileName } = await import('../src/settingsIo.ts')

const now = new Date('2026-12-30T02:03:04.567Z')
const changed = Object.freeze({
  theme:'light', fontFamily:'dejaVu', fontSize:18, scrollback:12000, cursorStyle:'bar', cursorBlink:false,
})
const envelope = settings=>({format:'harbor-settings',version:1,exportedAt:now.toISOString(),settings})
const bytes = text=>new TextEncoder().encode(text).buffer
const read = (text,current=defaults)=>previewSettings(bytes(text),current)
const preview = (settings,current)=>read(JSON.stringify(envelope(settings)),current)

test('round trip restores all six options, with the same version and UTC export time',()=>{
  const text = serializeSettings(changed,now)
  assert.deepEqual(JSON.parse(text),envelope(changed))
  const plan = read(text,Object.freeze({...defaults}))
  assert.deepEqual(plan,{ignored:[],errors:[],changes:Object.keys(changed),next:changed})
  assert.equal(serializeSettings(plan.next,now),text)
  assert.equal(settingsError(plan.next),'')
})

test('export includes only known scalar fields and rejects invalid current values',()=>{
  const extra = {...changed,extra:{sample:1},toJSON:()=>({extra:true})}
  assert.deepEqual(JSON.parse(serializeSettings(extra,now)),envelope(changed))
  for (const value of [{...changed,fontSize:9},{...changed,fontFamily:{label:'demo'}},{...changed,cursorBlink:undefined}]) {
    assert.throws(()=>serializeSettings(value,now))
  }
})

test('file name uses the local date, independent of the UTC day and year',()=>{
  const original = process.env.TZ
  try {
    process.env.TZ = 'America/New_York'
    const instant = new Date('2027-01-01T02:00:00Z')
    assert.equal(settingsFileName(instant),'harbor-settings-2026-12-31.json')
    assert.equal(JSON.parse(serializeSettings(defaults,instant)).exportedAt,'2027-01-01T02:00:00.000Z')
    assert.equal(settingsFileName(new Date(2027,1,4)),'harbor-settings-2027-02-04.json')
  } finally {
    if (original===undefined) delete process.env.TZ
    else process.env.TZ = original
  }
})

test('wrong, absent and string versions fail without coercion',()=>{
  for (const version of [2,0,-1,1.5,'1',true,null,undefined,{},[1]]) {
    assert.throws(()=>read(JSON.stringify({...envelope(changed),version})),/版本 1/)
  }
})

test('requires a settings export envelope and an object payload',()=>{
  for (const data of [null,[],42,'text',defaults,{version:1,settings:changed},
    {...envelope(changed),format:'harbor-snippets'},...[undefined,null,[],false,'{}',1].map(envelope)]) {
    assert.throws(()=>read(JSON.stringify(data)),/格式|settings 对象/)
  }
})

test('partial imports keep missing options, compare against the current values and preserve false',()=>{
  const current = Object.freeze({...changed,cursorBlink:true})
  const plan = read(JSON.stringify({format:'harbor-settings',version:1,
    settings:{cursorBlink:false,fontSize:18,theme:'dark'}}),current)
  assert.deepEqual(plan,{errors:[],ignored:[],changes:['theme','cursorBlink'],next:{...changed,theme:'dark'}})
  assert.equal(current.cursorBlink,true)
  assert.equal(current.theme,'light')
})

test('identical, empty and unknown-only settings never produce a save candidate',()=>{
  const noChange = {ignored:[],errors:[],changes:[]}
  assert.deepEqual(read(serializeSettings(changed,now),changed),noChange)
  assert.deepEqual(preview({}),noChange)
  assert.deepEqual(preview({fontSize:defaults.fontSize}),noChange)
  assert.deepEqual(preview({future:42}),{...noChange,ignored:['settings.future']})
})

test('ignores unknown keys at both levels, including prototype names, and drops unrelated current fields',()=>{
  const data = {...envelope({theme:'light',future:{fontSize:20},['__proto__']:{theme:'dark'},constructor:true}),
    future:{version:2,settings:{theme:'dark'}},toString:123}
  const plan = read(JSON.stringify(data),{...defaults,other:'demo'})
  assert.deepEqual(plan.ignored,['future','toString','settings.future','settings.__proto__','settings.constructor'])
  assert.deepEqual(plan.next,{...defaults,theme:'light'})
  assert.deepEqual(plan.changes,['theme'])
  assert.equal(Object.getPrototypeOf(plan.next),Object.prototype)
})

test('reports every invalid field together without retaining the provided values or a partial result',()=>{
  const invalid = {theme:'auto',fontFamily:'custom-font',fontSize:'11',scrollback:null,cursorStyle:[],cursorBlink:1}
  const plan = preview({...invalid,other:'demo'})
  assert.equal(plan.errors.length,6)
  for (const [key,value] of Object.entries(invalid)) {
    assert.ok(plan.errors.includes(key+' · '+settingsError({...defaults,[key]:value})))
  }
  assert.deepEqual(plan.ignored,['settings.other'])
  assert.deepEqual(plan.changes,[])
  assert.equal(plan.next,undefined)
  assert.doesNotMatch(JSON.stringify(plan),/custom-font/)
})

test('a single invalid type or enum also blocks unrelated valid changes',()=>{
  for (const [key,values] of Object.entries({
    theme:['LIGHT',' light','default',false],fontFamily:['Menlo','__proto__','toString',0],
    cursorStyle:['line','constructor',' block',true],cursorBlink:['false','true',0,1],
    fontSize:['14',true],scrollback:['5000',false],
  })) {
    for (const value of [...values,null,[],{}]) {
      const plan = preview({...changed,[key]:value})
      assert.equal(plan.errors.length,1)
      assert.ok(plan.errors[0].startsWith(key))
      assert.equal(plan.next,undefined)
      assert.deepEqual(plan.changes,[])
    }
  }
})

test('integer bounds are inclusive and fractional, overflowing and out-of-range numbers are rejected',()=>{
  for (const [key,min,max] of [['fontSize',10,24],['scrollback',1000,50000]]) {
    for (const value of [min,max]) assert.equal(preview({[key]:value}).next[key],value)
    for (const value of [min-1,max+1,min+0.1,-1,0]) {
      const plan = preview({[key]:value})
      assert.match(plan.errors[0],/整数/)
      assert.equal(plan.next,undefined)
    }
  }
  const overflow = read('{"format":"harbor-settings","version":1,"settings":{"fontSize":1e999}}')
  assert.match(overflow.errors[0],/字号/)
  assert.equal(overflow.next,undefined)
})

test('invalid export time is reported alongside invalid settings',()=>{
  for (const exportedAt of [null,1,false,'not-a-date',{}]) {
    const plan = read(JSON.stringify({...envelope({scrollback:10}),exportedAt}))
    assert.equal(plan.errors.length,2)
    assert.match(plan.errors[0],/exportedAt/)
    assert.match(plan.errors[1],/scrollback/)
    assert.equal(plan.next,undefined)
  }
})

test('duplicate recognized fields cannot hide a bad value, even with escaped names',()=>{
  const text = JSON.stringify(envelope({theme:'light'}))
  const duplicate = '{"version":2,'+text.slice(1).replace('"theme":','"th\\u0065me":false,"theme":')
  const plan = read(duplicate)
  assert.deepEqual(plan.errors,['version 字段重复。','theme 字段重复。'])
  assert.equal(plan.next,undefined)
  const other = {nested:[{theme:'light'}],text:'"theme":null, "version":2, {}[]'}
  assert.deepEqual(preview({theme:'light',other}).changes,['theme'])
})

test('malformed JSON and invalid UTF-8 give a fixed message without reflecting the source',()=>{
  for (const text of ['','  ','{"example":',JSON.stringify(envelope(changed))+'{}']) {
    assert.throws(()=>read(text),{message:'请选择有效的 UTF-8 JSON 文件。'})
  }
  const raw = new Uint8Array(bytes(JSON.stringify(envelope({extra:'X'}))))
  raw[raw.indexOf(88)] = 0xff
  assert.throws(()=>previewSettings(raw.buffer,defaults),/UTF-8 JSON/)
})

test('16 KiB byte limit includes the UTF-8 BOM, multibyte names and trailing whitespace',()=>{
  const text = '\uFEFF'+JSON.stringify(envelope({fontFamily:'menlo',未知:'演示'}))
  const full = text+' '.repeat(16*1024-bytes(text).byteLength)
  const plan = read(full)
  assert.deepEqual(plan.ignored,['settings.未知'])
  assert.equal(plan.next.fontFamily,'menlo')
  assert.throws(()=>read(full+' '),/16 KiB/)
})
