import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'

// Resolve the extensionless Vite import when running TypeScript directly in Node 22.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./api'?'./api.ts':id,ctx) }"
))
const {serializeThresholds,thresholdFileName,thresholdSummary} = await import('../src/thresholdSummary.ts')

const now = new Date('2026-12-30T02:03:04.567Z')
const limit = (percent,enabled=true)=>({enabled,percent})
const draft = (cpu=90,memory=90,disk=90)=>({cpu:limit(cpu),memory:limit(memory),disk:limit(disk)})
const exported = settings=>JSON.parse(serializeThresholds(settings,now))

test('all eight enabled combinations count only CPU, memory and disk',()=>{
  for (const cpu of [false,true]) for (const memory of [false,true]) for (const disk of [false,true]) {
    const settings = {cpu:limit(10,cpu),memory:limit(50,memory),disk:limit(80,disk),other:limit(1)}
    const {total,enabled,disabled,invalid} = thresholdSummary(settings)
    const count = [cpu,memory,disk].filter(Boolean).length
    assert.deepEqual([total,enabled,disabled,invalid],[3,count,3-count,[]])
  }
})

test('disabled values cannot set or share an extreme and remain in the export',()=>{
  for (const percent of [1,20,85,100]) {
    const settings = {...draft(85,20),disk:limit(percent,false)}
    const {min,max} = thresholdSummary(settings)
    assert.deepEqual(min,{percent:20,metrics:['memory']})
    assert.deepEqual(max,{percent:85,metrics:['cpu']})
    assert.deepEqual(exported(settings).thresholds,settings)
  }
})

test('ties at either extreme keep every matching metric in dialog order',()=>{
  const low = thresholdSummary({disk:limit(1),memory:limit(100),cpu:limit(1)})
  assert.deepEqual(low.min,{percent:1,metrics:['cpu','disk']})
  assert.deepEqual(low.max,{percent:100,metrics:['memory']})
  const high = thresholdSummary(draft(1,100,100))
  assert.deepEqual(high.min,{percent:1,metrics:['cpu']})
  assert.deepEqual(high.max,{percent:100,metrics:['memory','disk']})
})

test('default thresholds and a single enabled metric each have equal extrema',()=>{
  const defaults = thresholdSummary(draft())
  assert.deepEqual(defaults.min,{percent:90,metrics:['cpu','memory','disk']})
  assert.deepEqual(defaults.max,defaults.min)
  const single = thresholdSummary({cpu:limit(30,false),memory:limit(45),disk:limit(90,false)})
  assert.deepEqual(single.min,{percent:45,metrics:['memory']})
  assert.deepEqual(single.max,single.min)
})

test('all disabled has no extrema and still exports the complete configuration',()=>{
  const settings = {cpu:limit(1,false),memory:limit(70,false),disk:limit(100,false)}
  assert.deepEqual(thresholdSummary(settings),{total:3,enabled:0,disabled:3,invalid:[],min:null,max:null})
  assert.deepEqual(exported(settings).thresholds,settings)
})

test('invalid active percentages suppress both extrema and reject export without coercion',()=>{
  for (const value of [0,-1,101,1.5,99.99,NaN,Infinity,-Infinity,'','90',true,null,undefined,{value:90}]) {
    const settings = {cpu:limit(30),memory:limit(value),disk:limit(85)}
    const summary = thresholdSummary(settings)
    assert.deepEqual(summary,{total:3,enabled:3,disabled:0,invalid:['memory'],min:null,max:null})
    assert.throws(()=>serializeThresholds(settings,now),/告警阈值/)
  }
})

test('invalid disabled limits block export without changing the valid enabled range',()=>{
  const settings = {cpu:limit(0,false),memory:limit(80),disk:limit(100.5,false)}
  const {invalid,min,max} = thresholdSummary(settings)
  assert.deepEqual(invalid,['cpu','disk'])
  assert.deepEqual(min,{percent:80,metrics:['memory']})
  assert.deepEqual(max,min)
  assert.throws(()=>serializeThresholds(settings,now),/告警阈值/)
})

test('missing metrics and non-boolean flags cannot be serialized',()=>{
  assert.throws(()=>serializeThresholds({cpu:limit(30),disk:limit(50)},now))
  for (const enabled of ['false',0,1,null,undefined,{extra:'demo'}]) {
    const settings = {...draft(),disk:{enabled,percent:80}}
    assert.deepEqual(thresholdSummary(settings).invalid,['disk'])
    assert.throws(()=>serializeThresholds(settings,now),/告警阈值/)
  }
})

test('JSON uses the versioned envelope, UTC milliseconds and only whitelisted scalar fields',()=>{
  const settings = {cpu:limit(1),memory:limit(100),disk:limit(75,false)}
  const unexpected = {id:'fake',profile:{name:'demo'},extra:'unused',toJSON:()=>({extra:true})}
  const input = {
    ...unexpected,format:'other',version:9,exportedAt:'other',network:limit(5),
    cpu:{...settings.cpu,...unexpected},memory:{...settings.memory,threshold:12},
    disk:{...settings.disk,...unexpected},
  }
  assert.deepEqual(exported(input),{
    format:'harbor-metric-thresholds',version:1,exportedAt:'2026-12-30T02:03:04.567Z',thresholds:settings,
  })
})

test('summary and export follow edits without mutating the loaded settings',()=>{
  const loaded = Object.freeze(draft())
  for (const entry of Object.values(loaded)) Object.freeze(entry)
  const edited = Object.freeze({...loaded,cpu:limit(28),disk:limit(90,false)})
  assert.equal(thresholdSummary(edited).min.percent,28)
  assert.deepEqual(exported(edited).thresholds,edited)
  assert.deepEqual(exported(loaded).thresholds,draft())
  assert.equal(thresholdSummary(loaded).enabled,3)
})

test('file name uses the local calendar date even across a UTC year boundary',()=>{
  const original = process.env.TZ
  try {
    process.env.TZ = 'America/New_York'
    const instant = new Date('2027-01-01T02:00:00Z')
    assert.equal(thresholdFileName(instant),'harbor-metric-thresholds-2026-12-31.json')
    assert.equal(JSON.parse(serializeThresholds(draft(),instant)).exportedAt,'2027-01-01T02:00:00.000Z')
    assert.equal(thresholdFileName(new Date(2027,1,4)),'harbor-metric-thresholds-2027-02-04.json')
  } finally {
    if (original===undefined) delete process.env.TZ
    else process.env.TZ = original
  }
})
