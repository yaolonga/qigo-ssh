import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { listenAddr, validateForward } from '../src/forward.ts'
import { allForwards, filterForwards, forwardJson } from '../src/forwardList.ts'
import { sortForwards } from '../src/forwardSort.ts'

// Resolve the same extensionless imports as Vite when stripping types in Node.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(['./forward','./forwardList','./forwardSort','./portRisk'].includes(id)?id+'.ts':id,ctx) }"
))
const {allForwardFilters,forwardHealth,filterForwardHealth,forwardRiskLabels} = await import('../src/forwardHealth.ts')

const profileId = 'demo'
const local = Object.freeze({id:'l',profileId,name:'Demo Z',type:'local',localHost:'localhost',localPort:15432,
  targetHost:'Db.Example.invalid',targetPort:5432})
const proxy = Object.freeze({id:'d',profileId,name:'Proxy',type:'dynamic',localHost:'127.0.0.1',localPort:1080})
const remote = Object.freeze({id:'r',profileId,name:'Preview',type:'remote',localHost:'::1',localPort:1080,remotePort:15432})
const beta = Object.freeze({...local,id:'b',name:'Demo B',localPort:25432})
const first = Object.freeze({...proxy,id:'d1',name:'Duplicate A',localPort:local.localPort})
const second = Object.freeze({...proxy,id:'d2',name:'Duplicate B',localPort:beta.localPort})
const wide = Object.freeze({...proxy,id:'w',name:'Demo Wildcard',localHost:'0.0.0.0',localPort:8080})
const bad = Object.freeze({...local,id:'x',name:'Demo Missing',targetHost:'',localPort:8081})
const rows = Object.freeze([local,first,proxy,remote,wide,bad,beta,second])
const running = rule=>({rule,phase:'running',listenAddr:listenAddr(rule),activeConnections:1,lastError:'模拟接入提示'})
const statuses = new Map([
  [local.id,running(local)],[beta.id,running(beta)],[first.id,{rule:first,phase:'starting'}],
  [remote.id,{rule:remote,phase:'error',message:'模拟错误'}],[wide.id,{rule:wide,phase:'stopped',message:'模拟停止'}],
])
const counts = {all:8,conflict:4,invalid:1,attention:1,loopback:2}
const check = (rules,states=new Map())=>forwardHealth(rules,states,profileId)
const assessment = rule=>check([rule]).byId.get(rule.id)
const ids = rules=>rules.map(r=>r.id)
const view = check(rows,statuses)
const match = (filters={},sort=null)=>filterForwardHealth(view,statuses,{...allForwardFilters,...filters},sort)

test('三类规则按各自的监听位置判定，回环地址和两端端口边界可用',()=>{
  for (const localHost of ['127.0.0.1','localhost','::1']) {
    for (const port of [1,65535]) {
      for (const rule of [{...local,targetPort:port,targetHost:'2001:db8::7'},proxy,{...remote,remotePort:port}]) {
        const row = {...rule,localHost,localPort:port}
        validateForward(row,[])
        assert.deepEqual(assessment(row),{level:'loopback',reason:''})
      }
    }
  }
})

test('通配监听和非允许地址需注意，目标地址不当作监听地址',()=>{
  for (const rule of [local,proxy]) {
    for (const localHost of ['0.0.0.0','*','::','[::]','0:0:0:0:0:0:0:0']) {
      const row = {...rule,localHost}
      assert.deepEqual(assessment(row),{level:'attention',reason:'监听全部地址'})
      assert.throws(()=>validateForward(row,[]),/回环地址/)
    }
    for (const localHost of ['192.0.2.1','2001:db8::1','127.0.0.2','host.invalid']) {
      const result = assessment({...rule,localHost})
      assert.equal(result.level,'attention')
      assert.doesNotMatch(result.reason,/全部地址/)
    }
  }
  assert.equal(assessment({...local,targetHost:'0.0.0.0'}).level,'loopback')
  assert.equal(assessment({...remote,localHost:'0.0.0.0'}).level,'invalid')
})

test('动态没有固定目标，非本类型遗留字段不参与检查、搜索或导出',()=>{
  const stale = [{...local,remotePort:-1},{...proxy,targetHost:'stale.invalid',targetPort:-1,remotePort:0},
    {...remote,targetHost:'stale.invalid',targetPort:0}]
  const health = check(stale)
  assert.equal(health.counts.loopback,3)
  assert.deepEqual(filterForwardHealth(health,undefined,{...allForwardFilters,query:'stale'}),[])
  assert.deepEqual(JSON.parse(forwardJson(filterForwardHealth(health,undefined))),[local,proxy,remote])
})

test('本地与动态共享端点，localhost 等同 IPv4 回环，三方重复逐条计数',()=>{
  const third = {...local,id:'t',localHost:'127.0.0.1',targetPort:1}
  const v6 = {...first,id:'v6',localHost:'::1'}
  for (const order of [[local,first,third,v6],[third,v6,first,local]]) {
    const health = check(order)
    assert.equal(health.counts.conflict,3)
    assert.equal(health.byId.get('v6').level,'loopback')
    for (const rule of [local,first,third]) {
      assert.match(health.byId.get(rule.id).reason,/本地监听.*重复/)
      assert.throws(()=>validateForward(rule,order),/被其他转发规则使用/)
    }
    assert.deepEqual(filterForwardHealth(health,new Map(),{...allForwardFilters,risk:'conflict'}),order.filter(r=>r!==v6))
  }
})

test('跨连接本机监听参与判重，其他连接的规则不参与计数、匹配和导出',()=>{
  const other = {...first,profileId:'other'}
  const health = check([local,remote,other,{...remote,id:'r2',profileId:'other'}])
  assert.deepEqual(health.counts,{all:2,conflict:1,invalid:0,attention:0,loopback:1})
  assert.equal(health.byId.get(local.id).level,'conflict')
  assert.equal(health.byId.has(other.id),false)
  assert.deepEqual(JSON.parse(forwardJson(filterForwardHealth(health,new Map()))),[local,remote])
  const moved = {...other,localPort:4000}
  assert.equal(check([local,other],new Map([[other.id,running(moved)]])).counts.conflict,0)
  assert.equal(check([local],new Map([[other.id,running(other)]])).counts.conflict,1)
})

test('远程转发只按同连接的服务器端口判重，本机目标和本地监听可同端口',()=>{
  const one = {...remote,localHost:proxy.localHost}
  const two = {...one,id:'r2',remotePort:1}
  const three = {...one,id:'r3',localPort:2}
  assert.equal(check([one,two,proxy,local]).counts.loopback,4)
  const health = check([one,two,three,local,proxy])
  assert.equal(health.counts.conflict,2)
  for (const row of [one,three]) assert.match(health.byId.get(row.id).reason,/服务器监听端口重复/)
  assert.deepEqual(ids(filterForwardHealth(health,statuses,{...allForwardFilters,risk:'conflict'})),['r','r3'])
})

test('先按 ID 合并活动快照，同 ID 原位替换，停止与出错快照不覆盖保存值',()=>{
  const changed = {...proxy,localPort:local.localPort}
  const states = new Map([[proxy.id,running(changed)],[second.id,{phase:'starting',rule:second}],
    [local.id,{phase:'stopped',rule:{...bad,id:local.id}}],[remote.id,{phase:'error',rule:remote,message:'失败'}]])
  const health = check([proxy,beta,local],states)
  assert.deepEqual(filterForwardHealth(health,states),[changed,beta,local,second])
  assert.equal(health.counts.conflict,4)
  assert.equal(check([proxy],states).counts.conflict,0)
  assert.deepEqual(filterForwardHealth(check(undefined,states),states),[changed,second])
})

test('保存值与同 ID 的多份快照只计一行，不与自己冲突',()=>{
  const next = {...local,name:'Latest'}
  const states = new Map([[local.id,running(next)]])
  const health = check([local,{...local}],states)
  assert.equal(health.counts.loopback,1)
  assert.equal(filterForwardHealth(health,states)[0],next)
  const other = {...next,profileId:'other'}
  const isolated = check([local],new Map([[other.id,running(other)]]))
  assert.deepEqual(isolated.counts,health.counts)
  assert.equal(filterForwardHealth(isolated,undefined)[0],local)
})

test('空清单、尚未读取和仅有其他连接时，各档均为零',()=>{
  for (const rules of [[],undefined,[{...local,profileId:'other'}]]) {
    const health = check(rules)
    assert.deepEqual(health.counts,{all:0,conflict:0,invalid:0,attention:0,loopback:0})
    for (const risk of Object.keys(forwardRiskLabels)) {
      assert.deepEqual(filterForwardHealth(health,undefined,{...allForwardFilters,risk},{column:'name',descending:true}),[])
    }
  }
})

test('异常端口拒绝隐式转换，按转发方向区分目标与监听，不用坏端口判重',()=>{
  for (const value of [0,-1,1.5,65536,NaN,Infinity,-Infinity,null,undefined,true,'22',{},[]]) {
    for (const [rule,key,location] of [[local,'localPort','本地监听'],[proxy,'localPort','本地监听'],
      [local,'targetPort','目标'],[remote,'remotePort','服务器监听'],[remote,'localPort','本机目标']]) {
      assert.deepEqual(assessment({...rule,[key]:value}),{level:'invalid',reason:location+'端口异常'})
    }
    assert.equal(check([{...local,localPort:value},{...first,localPort:value}]).counts.invalid,2)
  }
})

test('空白、缺失及非字符串主机均归异常，保留原有主机与名称校验',()=>{
  for (const value of ['', ' 　\t', undefined, null, false, 123, {}, []]) {
    for (const row of [{...local,targetHost:value},{...proxy,localHost:value},{...remote,localHost:value}]) {
      assert.equal(assessment(row).level,'invalid')
      assert.match(assessment(row).reason,/缺少/)
    }
  }
  for (const row of [{...local,targetHost:'bad host'},{...local,targetHost:'bad::ip'},
    {...remote,localHost:'db.invalid'},{...proxy,name:' '},{...proxy,name:'a'.repeat(129)}]) {
    assert.equal(assessment(row).level,'invalid')
    assert.throws(()=>validateForward(row,[]),error=>error.message===assessment(row).reason)
  }
})

test('异常字段仍可搜索其他有效字段，保留原行，嵌套字段仍会被 JSON 导出拒绝',()=>{
  for (const row of [{...local,targetHost:{value:'not searchable'}},{...local,name:null},
    {...proxy,localHost:[]},{...remote,remotePort:{toString:null}},{...local,targetPort:null}]) {
    const health = check([row])
    const query = row.name===null ? 'db.example' : row.name
    const result = filterForwardHealth(health,statuses,{...allForwardFilters,risk:'invalid',query})
    assert.equal(result.length,1)
    assert.equal(result[0],row)
    assert.throws(()=>forwardJson(result),/无法导出/)
    assert.deepEqual(filterForwardHealth(health,statuses,{...allForwardFilters,query:'not searchable'}),[])
  }
})

test('只读取所属类型和搜索需要的字段，异常记录也不展开额外属性',()=>{
  const row = {...proxy,localHost:null,
    get extra() { throw Error('不应读取额外属性') },
    get targetHost() { throw Error('动态规则没有固定目标') },
    get remotePort() { throw Error('动态规则没有服务器监听端口') },
  }
  const health = check([row])
  const found = filterForwardHealth(health,new Map(),{...allForwardFilters,query:'proxy',risk:'invalid'})
  assert.equal(found[0],row)
  assert.throws(()=>forwardJson(found),/无法导出/)
})

test('未知类型不误占端点，非法风险条件回退全部并保留其他筛选',()=>{
  for (const value of ['future','__proto__','constructor',undefined,null,{},[]]) {
    const health = check([local,{...first,type:value}])
    assert.equal(health.counts.invalid,1)
    assert.equal(health.counts.loopback,1)
    assert.deepEqual(match({risk:value,type:'local',phase:'running',query:'demo b'}),[beta])
  }
})

test('一条规则只进一档，缺失目标优先，重复监听优先于通配提示',()=>{
  const repeated = {...wide,id:'w2'}
  const missing = {...local,id:'m',targetHost:null}
  const health = check([wide,repeated,missing,local])
  assert.deepEqual(health.counts,{all:4,conflict:3,invalid:1,attention:0,loopback:0})
  assert.equal(health.byId.get(missing.id).level,'invalid')
})

test('完整计数不随档位、排序或零匹配改变，清除筛选保留排序',()=>{
  const sort = {column:'name',descending:true}
  assert.deepEqual(allForwardFilters,{...allForwards,risk:'all'})
  for (const [risk,expected] of Object.entries({all:ids(rows),conflict:['l','d1','b','d2'],
    invalid:['x'],attention:['w'],loopback:['d','r']})) {
    assert.deepEqual(ids(match({risk})),expected)
    assert.equal(expected.length,counts[risk])
    assert.deepEqual(match({risk,query:'无匹配'},sort),[])
    assert.deepEqual(view.counts,counts)
  }
  assert.deepEqual(match(allForwardFilters,sort),sortForwards(rows,statuses,sort))
})

test('只看匹配的运行中本地规则仍显示隐藏对端造成的冲突，JSON 跟随排序且无风险字段',()=>{
  const filters = {query:'  DB.EXAMPLE.invalid:5432 ',type:'local',phase:'running',risk:'conflict'}
  const result = match(filters,{column:'name',descending:false})
  assert.deepEqual(ids(result),['b','l'])
  assert.equal(result[0],beta)
  assert.equal(result[1],local)
  assert.deepEqual(JSON.parse(forwardJson(result)),[beta,local])
  for (const changed of [{risk:'loopback'},{phase:'stopped'},{type:'dynamic'},{query:'冲突'}]) {
    assert.deepEqual(match({...filters,...changed}),[])
  }
})

test('运行警告、启动中、已停止、出错、状态缺项沿用原状态语义',()=>{
  assert.deepEqual(match({risk:'conflict',phase:'starting'}),[first])
  assert.deepEqual(match({risk:'conflict',phase:'running'}),[local,beta])
  assert.deepEqual(match({risk:'loopback',phase:'error',query:'[::1]:1080'}),[remote])
  assert.deepEqual(match({risk:'loopback',phase:'stopped'}),[proxy])
  assert.deepEqual(match({risk:'attention',phase:'stopped'}),[wide])
  assert.deepEqual(match({risk:'conflict',query:'127.0.0.1:15432'}),[local,first])
})

test('状态读取失败时不沿用旧阶段，风险筛选和状态排序仍可用',()=>{
  const find = phase=>filterForwardHealth(view,undefined,{...allForwardFilters,phase,risk:'conflict'},
    {column:'phase',descending:true})
  for (const phase of ['running','starting','stopped','error']) assert.deepEqual(find(phase),[])
  assert.deepEqual(find('all'),[beta,local,first,second])
  assert.deepEqual(view.counts,counts)
})

test('全部风险、三键双向和默认顺序与原筛选排序一致，规则与快照不变',()=>{
  const original = structuredClone({rows,statuses})
  const sorts = [null,...['name','type','phase'].flatMap(column=>[false,true].map(descending=>({column,descending})))]
  for (const sort of sorts) for (const query of ['',' Demo ','127.0.0.1:15432','[::1]:1080']) {
    for (const type of ['all','local','remote','dynamic']) for (const phase of ['all','running','starting','stopped','error']) {
      const filters = {query,type,phase}
      const prior = sortForwards(filterForwards(rows,statuses,filters),statuses,sort)
      assert.deepEqual(match(filters,sort),prior)
      for (const risk of ['invalid','conflict','attention','loopback']) {
        assert.deepEqual(match({...filters,risk},sort),prior.filter(row=>view.byId.get(row.id).level===risk))
      }
    }
  }
  assert.deepEqual({rows,statuses},original)
})

test('2,048 条规则按完整清单判重，筛选后导出原始规则，刷新解除冲突',()=>{
  const rules = Array.from({length:2048},(_,i)=>Object.freeze({
    ...(i%2===0 ? local : proxy),id:String(i),localPort:10000+Math.floor(i/2),
  }))
  const health = check(rules)
  assert.equal(health.counts.conflict,2048)
  const filters = {...allForwardFilters,type:'local',risk:'conflict'}
  const found = filterForwardHealth(health,new Map(),filters)
  assert.equal(found.length,1024)
  assert.deepEqual(JSON.parse(forwardJson(found)),rules.filter(row=>row.type==='local'))
  const refreshed = check(found)
  assert.equal(refreshed.counts.loopback,1024)
  assert.deepEqual(filterForwardHealth(refreshed,new Map(),filters),[])
  assert.equal(health.counts.conflict,2048)
})
