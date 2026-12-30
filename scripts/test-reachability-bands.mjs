import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import {
  bandFilters, filterReachabilityBands, reachabilityBand, reachabilityBandSummary,
} from '../src/reachabilityBands.ts'

// Node needs the .ts extension on the two imports used by the existing view.
register('data:text/javascript,'+encodeURIComponent(`
  export function resolve(id,ctx,next) {
    if (ctx.parentURL?.endsWith('/reachabilityFilter.ts') && ['./reachabilityExport','./reachabilitySort'].includes(id)) id+='.ts'
    return next(id,ctx)
  }
`))
const {filterReachabilityRows,reachabilityView,reachabilityViewCsv} = await import('../src/reachabilityFilter.ts')

const time = new Date('2026-12-30T01:02:03.456Z')
const profile = (id,name=id,host=id+'.invalid')=>({id,name,host,port:22})
const done = (latencyMs,reachable=true)=>({
  phase:'done',time,result:{reachable,latencyMs,isJump:true,checkedName:'Edge A',message:reachable?'TCP 可达':'连接被拒绝'},
})
const index = new Map([
  profile('zero','Web 1','2001:db8::1'),profile('high','Web 10'),profile('wait','Web 4'),
  profile('refused','Web 3'),profile('missing'),profile('first','Web 2'),
  profile('failed'),profile('second','Web 02'),profile('slow'),profile('run'),profile('late'),profile('fresh'),
].map(p=>[p.id,p]))
const checks = new Map([
  ['second',done(20)],['first',done(20)],['high',done(99)],['zero',done(0)],
  ['slow',done(100)],['late',done(300)],['refused',done(0,false)],['missing',done(undefined)],
  ['failed',{phase:'done',time,failure:'模拟异常原文'}],['removed',done(99)],
  ['wait',{...done(20),phase:'queued'}],['run',{...done(300),phase:'running'}],
])
const {rows,summary} = reachabilityView(index,checks)
rows.forEach(Object.freeze)
Object.freeze(rows)
const ids = matches=>matches.map(row=>row.id)
const matches = (band,status='all',query='',sort=null)=>
  filterReachabilityBands(filterReachabilityRows(rows,status,query,sort).matches,band)
const totals = input=>Object.fromEntries(reachabilityBandSummary(input).map(({key,count,percent})=>[key,[count,percent]]))

for (const [key,label,values] of [
  ['fast','极快',[0,1,19]],['normal','正常',[20,21,99]],
  ['slow','偏慢',[100,101,299]],['verySlow','很慢',[300,301,Number.MAX_SAFE_INTEGER]],
]) {
  test(label+'档按可达的整数毫秒划分，覆盖上下边界',()=>{
    assert.equal(bandFilters[key].label,label)
    for (const latencyMs of values) assert.equal(reachabilityBand({status:'reachable',latencyMs}),key)
  })
}

test('建连失败的有效耗时独立归不可达，0 ms 和很长的超时均不进入速度档',()=>{
  for (const latencyMs of [0,19,20,100,300,5000]) {
    assert.equal(reachabilityBand({status:'unreachable',latencyMs}),'unreachable')
  }
  assert.deepEqual(ids(matches('unreachable','unreachable','被拒绝')),['refused'])
  assert.deepEqual(matches('fast','unreachable'),[])
})

test('缺失、负数、非有限、非安全整数和非数值不转换，延迟归未知，保留原检测状态',()=>{
  for (const status of ['reachable','unreachable']) {
    assert.equal(reachabilityBand({status}),'unknown')
    for (const latencyMs of [null,undefined,-1,NaN,Infinity,-Infinity,19.9,2**53,'0','20','',false,{},[]]) {
      const row = Object.freeze({status,latencyMs})
      assert.equal(reachabilityBand(row),'unknown')
      assert.deepEqual(filterReachabilityBands([row],'unknown'),[row])
      assert.deepEqual(filterReachabilityBands([row],'fast'),[])
    }
  }
  assert.deepEqual(ids(matches('unknown','reachable')),['missing'])
  assert.deepEqual(ids(matches('unknown','unknown','检测失败')),['failed'])
  assert.deepEqual(matches('unknown','all','模拟异常原文'),[])
})

test('未知或非法状态即使携带有效毫秒也不能进入速度档，未完成项优先忽略旧耗时',()=>{
  for (const status of ['unknown','all','other','constructor','__proto__',undefined,null,1]) {
    assert.equal(reachabilityBand({status,latencyMs:0}),'unknown')
  }
  for (const status of ['unchecked','queued','running']) {
    for (const latencyMs of [0,900,NaN,undefined]) assert.equal(reachabilityBand({status,latencyMs}),'unchecked')
  }
})

test('按全库计数含未完成项，忽略已删除连接，所有分档互斥且与状态分母分开',()=>{
  const before = totals(rows)
  assert.deepEqual(before,{
    all:[12,100],fast:[1,8],normal:[3,25],slow:[1,8],verySlow:[1,8],
    unreachable:[1,8],unchecked:[3,25],unknown:[2,17],
  })
  assert.deepEqual(summary.all,{count:9,percent:100})
  assert.deepEqual(summary.reachable,{count:7,percent:78})
  const seen = []
  for (const {key,count} of reachabilityBandSummary(rows)) {
    assert.equal(matches(key).length,count)
    if (key!=='all') seen.push(...ids(matches(key)))
    assert.deepEqual(matches(key,'all','无匹配'),[])
  }
  assert.deepEqual(seen.sort(),[...index.keys()].sort())
  assert.deepEqual(totals(rows),before)
  assert.deepEqual(ids(rows),[...index.keys()])
})

test('独立四舍五入，三等分各 33%，八分之一为 13%，同名同端点也分开计数',()=>{
  const same = Array.from({length:8},(_,i)=>({...rows[0],id:String(i),latencyMs:i===0?0:i===1?20:100}))
  assert.deepEqual(totals(same).fast,[1,13])
  assert.deepEqual(totals(same).slow,[6,75])
  for (const key of ['fast','normal','slow']) assert.deepEqual(totals(same.slice(0,3))[key],[1,33])
})

test('空库所有档位均为零，零匹配导出仅有九列表头',()=>{
  const empty = reachabilityView(new Map(),checks)
  const header = '连接名,目标地址,目标端口,状态,延迟(ms),检查时间(UTC),错误摘要,检测范围,入口名称\r\n'
  for (const key of Object.keys(bandFilters)) {
    assert.deepEqual(totals(empty.rows)[key],[0,0])
    assert.deepEqual(filterReachabilityBands(empty.rows,key),[])
  }
  assert.equal(reachabilityViewCsv(matches('verySlow','unchecked')),header)
})

test('首次检测前未检测占 100%，进行中三种阶段合并筛选，导出仍保留各自状态',()=>{
  const cold = reachabilityView(index,new Map())
  assert.deepEqual(totals(cold.rows).unchecked,[12,100])
  assert.deepEqual(totals(cold.rows).unknown,[0,0])
  assert.deepEqual(ids(matches('unchecked')),['wait','run','fresh'])
  assert.deepEqual(matches('unchecked','all','Edge A'),[])
  const csv = reachabilityViewCsv(matches('unchecked','unchecked','web'))
  assert.deepEqual(csv.split('\r\n').slice(1,-1),['Web 4,wait.invalid,22,等待检测,,,,,'])
})

test('从可达转入复测再收到新结果，旧值退出，新档位与当前关键词重新匹配',()=>{
  const updated = new Map(checks)
  for (const phase of ['queued','running']) {
    updated.set('zero',{...done(0),phase})
    const view = reachabilityView(index,updated)
    assert.deepEqual(totals(view.rows).unchecked,[4,33])
    assert.deepEqual(filterReachabilityBands(view.rows,'fast'),[])
    assert.deepEqual(ids(filterReachabilityBands(view.rows,'unchecked')),['zero','wait','run','fresh'])
  }
  updated.set('zero',done(300))
  const view = reachabilityView(index,updated)
  const found = filterReachabilityRows(view.rows,'reachable','[2001:db8::1]:22')
  assert.deepEqual(ids(filterReachabilityBands(found.matches,'verySlow')),['zero'])
  assert.deepEqual(totals(view.rows).verySlow,[2,17])
  assert.deepEqual(totals(rows).fast,[1,8])
})

test('按档位、状态和关键词取交集，支持 IPv6、目标端口、入口、大小写与空白',()=>{
  for (const [band,status,query,expected] of [
    ['fast','reachable',' [2001:DB8::1]:22 ',['zero']],['fast','unknown','web',[]],
    ['normal','reachable','  wEb ',['high','first','second']],['normal','all','eDGE A',['high','first','second']],
    ['normal','all','FIRST.invalid:22',['first']],['normal','unchecked','Web',[]],
    ['slow','reachable','web',[]],['verySlow','all','  ',['late']],['unreachable','all','Edge A',['refused']],
  ]) assert.deepEqual(ids(matches(band,status,query)),expected)
})

test('原序、三键双向及并列保持原有稳定顺序，分档筛选不改输入',()=>{
  const original = ['high','first','second']
  assert.deepEqual(ids(matches('normal')),original)
  for (const descending of [false,true]) {
    for (const column of ['latencyMs','name','status']) {
      const sort = {column,descending}
      const before = filterReachabilityRows(rows,'reachable','web',sort)
      const sorted = Object.freeze(before.matches)
      const ordered = filterReachabilityBands(sorted,'normal')
      assert.deepEqual(ids(ordered),column==='status'||descending ? original : ['first','second','high'])
      assert.deepEqual(ordered,sorted.filter(row=>original.includes(row.id)))
      assert.deepEqual(before.counts,{all:12,reachable:7,unreachable:1,unknown:1,unchecked:3})
    }
  }
})

test('非法档位回退到全部档位，仍保留已有搜索、状态与排序',()=>{
  const sorted = filterReachabilityRows(rows,'reachable','web',{column:'name',descending:true}).matches
  for (const band of [undefined,null,'all','other','constructor','__proto__','toString',1,{},['fast']]) {
    assert.deepEqual(filterReachabilityBands(sorted,band),sorted)
  }
})

test('九列 CSV 与分档后的列表同序，跳板入口、目标、UTC、零值与未知状态保持原口径',()=>{
  const sorted = matches('normal','reachable','edge',{column:'latencyMs',descending:false})
  const lines = input=>reachabilityViewCsv(input).split('\r\n').slice(1,-1)
  assert.deepEqual(lines(sorted),['Web 2,first','Web 02,second','Web 10,high'].map((pair,i)=>
    pair+'.invalid,22,可达,'+(i===2?99:20)+',2026-12-30T01:02:03.456Z,,仅测跳板机,Edge A'))
  assert.deepEqual(lines(matches('fast')),['Web 1,2001:db8::1,22,可达,0,2026-12-30T01:02:03.456Z,,仅测跳板机,Edge A'])
  assert.deepEqual(lines(matches('unknown')),[
    'missing,missing.invalid,22,可达,,2026-12-30T01:02:03.456Z,,仅测跳板机,Edge A',
    'failed,failed.invalid,22,未知,,2026-12-30T01:02:03.456Z,检测失败,,',
  ])
})

test('2,048 行交错数据含极小非零分组，按名称降序导出全部 1,024 条正常连接',()=>{
  const many = Array.from({length:2048},(_,i)=>({
    ...rows[0],id:String(i),name:'Web '+i,latencyMs:i%2 ? 20 : i===0 ? 0 : 100,
  }))
  assert.deepEqual(totals(many).fast,[1,0])
  assert.deepEqual(totals(many).normal,[1024,50])
  const filtered = filterReachabilityRows(many,'reachable','web',{column:'name',descending:true})
  const selected = filterReachabilityBands(filtered.matches,'normal')
  const expected = Array.from({length:1024},(_,i)=>String(2047-i*2))
  assert.deepEqual(ids(selected),expected)
  assert.deepEqual(reachabilityViewCsv(selected).split('\r\n').slice(1,-1).map(line=>line.split(',')[0]),
    expected.map(id=>'Web '+id))
})
