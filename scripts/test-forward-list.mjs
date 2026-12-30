import test from 'node:test'
import assert from 'node:assert/strict'
import {endpoint,listenAddr} from '../src/forward.ts'
import {allForwards,filterForwards,forwardFileName,forwardJson} from '../src/forwardList.ts'

const profileId = 'demo-profile'
const local = {id:'a1',profileId,name:'Dev "DB" 数据库',type:'local',localHost:'localhost',localPort:15432,
  targetHost:'Db.Example.invalid',targetPort:5432}
const remote = {id:'r2',profileId,name:'Dev 预览',type:'remote',localHost:'::1',localPort:8080,remotePort:18080}
const proxy = {id:'d3',profileId,name:'Dev 代理',type:'dynamic',localHost:'127.0.0.1',localPort:1080}
const opening = {id:'a4',profileId,name:'IPv6',type:'local',localHost:'::1',localPort:1,
  targetHost:'2001:db8::AB',targetPort:65535}
const failed = {id:'r5',profileId,name:'备用',type:'remote',localHost:'localhost',localPort:3100,remotePort:65535}
const idle = {id:'a6',profileId,name:'Dev 副本',type:'local',localHost:'127.0.0.1',localPort:25432,
  targetHost:'Db.Example.invalid',targetPort:5432}
const rules = [local,remote,proxy,opening,failed,idle]
const statuses = new Map([
  [proxy.id,{rule:proxy,phase:'running',listenAddr:listenAddr(proxy),activeConnections:2}],
  [remote.id,{rule:remote,phase:'stopped',message:'模拟停止'}],
  [opening.id,{rule:opening,phase:'starting'}],
  [failed.id,{rule:failed,phase:'error',message:'模拟失败'}],
  [local.id,{rule:local,phase:'running',listenAddr:listenAddr(local),activeConnections:0,lastError:'模拟告警'}],
])
const match = filters=>filterForwards(rules,statuses,{...allForwards,...filters})

test('default filters and whitespace keep rule order and identity without changing either snapshot',()=>{
  const original = structuredClone({rules,statuses})
  const result = match({})
  assert.deepEqual(result,rules)
  result.forEach((row,i)=>assert.equal(row,rules[i]))
  assert.deepEqual(match({query:' \t  '}),rules)
  forwardJson(match({type:'local',phase:'running',query:'dev'}))
  assert.deepEqual({rules,statuses},original)
})

test('literal search trims the query and ignores case within a name or one endpoint',()=>{
  for (const [query,expected] of [
    ['  DEv "db"  ',[local]],['数据',[local]],['  DB.Example.INV  ',[local,idle]],
    ['.invalid:5432',[local,idle]],['dev  副本',[]],['.*',[]],['数据库localhost',[]],
    ['15432db',[]],['demo-profile',[]],['r5',[]],['running',[]],['模拟',[]],['dynamic',[]],
  ]) assert.deepEqual(match({query}),expected,query)
})

test('every displayed listener and local endpoint is searchable, including normalized localhost',()=>{
  for (const rule of rules) {
    for (const query of [listenAddr(rule),endpoint(rule.localHost,rule.localPort)]) {
      assert.ok(match({query}).includes(rule),query)
    }
  }
  assert.deepEqual(match({query:'LOCALHOST:15432'}),[local])
  assert.deepEqual(match({query:'127.0.0.1:15432'}),[local])
  assert.deepEqual(match({query:'25432'}),[idle])
})

test('remote rules match the fixed server listener and the separate local service',()=>{
  for (const query of ['18080','127.0.0.1:18080','[::1]:8080','::1:8080']) {
    assert.deepEqual(match({query}),[remote],query)
  }
  assert.deepEqual(match({query:'[::1]:18080'}),[])
  assert.deepEqual(match({query:'127.0.0.1:8080'}),[])
  assert.deepEqual(match({query:'127.0.0.1:65535'}),[failed])
})

test('IPv6 targets and port limits are matched as text, including bracketed addresses',()=>{
  for (const query of ['2001:DB8::ab','[2001:db8::ab]:65535','[::1]:1']) {
    assert.deepEqual(match({query}),[opening],query)
  }
  assert.deepEqual(match({query:'65535'}),[opening,failed])
  assert.deepEqual(match({query:'65536'}),[])
})

test('each type is distinct and stale fields on other variants never match',()=>{
  assert.deepEqual(match({type:'local'}),[local,opening,idle])
  assert.deepEqual(match({type:'remote'}),[remote,failed])
  assert.deepEqual(match({type:'dynamic'}),[proxy])
  const stale = [{...local,remotePort:44444},{...remote,targetHost:'old.invalid',targetPort:44444},
    {...proxy,targetHost:'old.invalid',targetPort:44444,remotePort:44444}]
  for (const query of ['old.invalid','44444']) {
    assert.deepEqual(filterForwards(stale,statuses,{...allForwards,query}),[])
  }
  assert.deepEqual(JSON.parse(forwardJson(stale)),[local,remote,proxy])
})

test('phases follow the row labels, including missing status, stopped reason and running warning',()=>{
  assert.deepEqual(match({phase:'running'}),[local,proxy])
  assert.deepEqual(match({phase:'stopped'}),[remote,idle])
  assert.deepEqual(match({phase:'starting'}),[opening])
  assert.deepEqual(match({phase:'error'}),[failed])
  assert.deepEqual(filterForwards(rules,new Map(),{...allForwards,phase:'stopped'}),rules)
})

test('unavailable runtime leaves name and type usable but never guesses a phase',()=>{
  for (const phase of ['running','stopped','starting','error']) {
    assert.deepEqual(filterForwards(rules,undefined,{...allForwards,phase}),[])
  }
  assert.deepEqual(filterForwards(rules,undefined,{...allForwards,type:'remote',query:'dev'}),[remote])
})

test('the same filters follow status updates by rule ID and ignore unrelated runtime entries',()=>{
  const next = new Map(statuses)
  const filters = {...allForwards,phase:'running'}
  next.delete(proxy.id)
  next.set(opening.id,{rule:{...opening},phase:'running',listenAddr:listenAddr(opening),activeConnections:0})
  next.set('extra',{rule:{...proxy,id:'extra'},phase:'running',listenAddr:listenAddr(proxy),activeConnections:1})
  assert.deepEqual(filterForwards(rules,next,filters),[local,opening])
  assert.deepEqual(filterForwards(rules,statuses,filters),[local,proxy])
})

test('query, type and phase intersect and JSON contains exactly the matching rows in order',()=>{
  for (const [query,type,phase,expected] of [
    [' dev ','local','running',[local]],['dev','dynamic','running',[proxy]],
    ['db.example','local','stopped',[idle]],['dev','remote','stopped',[remote]],
    ['dev','all','stopped',[remote,idle]],['65535','remote','error',[failed]],
    ['dev','remote','running',[]],['dev','local','starting',[]],['db','dynamic','running',[]],
  ]) {
    const result = match({query,type,phase})
    assert.deepEqual(result,expected)
    assert.deepEqual(JSON.parse(forwardJson(result)),expected)
  }
})

test('export uses only rule fields and excludes credentials, keys, profiles and runtime details',()=>{
  const extra = {
    password:'fake-password',passphrase:'fake-phrase',privateKey:'fake-key',keyPath:'fake-path',
    apiKey:'fake-api-key',token:'fake-token',credentials:{user:'fake-user'},secrets:{demo:'fake-secret'},
    profile:{name:'fake-profile'},auth:'fake-auth',futureField:'fake-future',
    phase:'running',activeConnections:10,lastError:'fake-error',listenAddr:'fake-address',
  }
  const extended = rules.map(rule=>({...rule,...extra}))
  assert.deepEqual(JSON.parse(forwardJson(extended)),rules)
  assert.deepEqual(filterForwards(extended,statuses,{...allForwards,query:'fake-'}),[])
})

test('export never reads arbitrary properties or calls a source rule serializer',()=>{
  const rule = {...local,
    get secret() { assert.fail('unexpected property read') },
    toJSON() { assert.fail('unexpected rule serialization') },
  }
  assert.deepEqual(JSON.parse(forwardJson([rule])),[local])
})

test('nested data inside any allowed field blocks the entire export before serialization',()=>{
  const nested = {credentials:{password:'fake'},toJSON() { assert.fail('unexpected nested serialization') }}
  for (const rule of [local,remote,proxy]) {
    for (const field of Object.keys(rule)) {
      assert.throws(()=>forwardJson([idle,{...rule,[field]:nested}]),/无法导出/,field)
    }
  }
})

test('empty input and no matches serialize as an empty array',()=>{
  for (const result of [filterForwards([],statuses,allForwards),match({query:'no-such-rule'})]) {
    assert.deepEqual(result,[])
    assert.equal(forwardJson(result),'[]')
  }
})

test('filenames use the local calendar date with zero-padded month and day',()=>{
  assert.equal(forwardFileName(new Date(2026,11,31,23,59)),'harbor-forwards-2026-12-31.json')
  assert.equal(forwardFileName(new Date(2027,0,1,0,1)),'harbor-forwards-2027-01-01.json')
})
