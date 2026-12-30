import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { filterReachability, reachabilityCsv, reachabilitySnapshot } from '../src/reachabilityExport.ts'
import { sortReachability } from '../src/reachabilitySort.ts'

// Resolve the two extensionless imports the same way as Vite.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(['./reachabilityExport','./reachabilitySort'].includes(id)?id+'.ts':id,ctx) }"
))
const {filterReachabilityRows,reachabilityView,reachabilityViewCsv,statusFilters} = await import('../src/reachabilityFilter.ts')

const time = new Date('2026-12-30T12:34:56.789Z')
const profile = (id,name=id,host=id+'.invalid',port=22)=>Object.freeze({id,name,host,port,group:'隐藏分组'})
const saved = (...entries)=>new Map(entries.map(p=>[p.id,p]))
const done = (reachable,extra={})=>Object.freeze({
  phase:'done',time,
  result:Object.freeze({reachable,latencyMs:0,isJump:true,checkedName:'Edge A',message:reachable?'TCP 可达':'连接被拒绝',...extra}),
})
const retry = phase=>Object.freeze({
  ...done(false,{checkedName:'旧入口',message:'旧错误',latencyMs:987}),phase,failure:'旧异常',
})
const index = saved(
  profile('new','Web 10','2001:db8::5',2222),profile('ok','Web 2'),profile('wait','批处理'),
  profile('bad','Web 4'),profile('err','Worker'),profile('run','Web 3'),
)
const checks = new Map([
  ['run',retry('running')],['err',{phase:'done',time,failure:'模拟异常原文'}],['bad',done(false,{latencyMs:17})],
  ['removed',done(true)],['wait',retry('queued')],['ok',done(true)],
])
const {rows,summary,progress} = reachabilityView(index,checks)
rows.forEach(Object.freeze)
Object.freeze(rows)
const counts = {all:6,reachable:1,unreachable:1,unknown:1,unchecked:3}
const ids = matches=>matches.map(row=>row.id)
const filter = (...args)=>filterReachabilityRows(rows,...args)
const header = reachabilityCsv([])

for (const [key,label,expected] of [
  ['all','全部',['new','ok','wait','bad','err','run']],
  ['reachable','可达',['ok']],
  ['unreachable','不可达',['bad']],
  ['unknown','未知',['err']],
  ['unchecked','未检测',['new','wait','run']],
]) {
  test(label+'按已保存连接原序筛选，计数不受选择或搜索影响',()=>{
    assert.equal(statusFilters[key],label)
    const result = filter(key,' 　')
    assert.deepEqual(ids(result.matches),expected)
    assert.deepEqual(result.counts,counts)
    assert.equal(result.matches.length,counts[key])
    assert.deepEqual(filter(key,'无匹配'),{counts,matches:[]})
  })
}

test('全量进度、已完成占比与原快照一致，忽略已删除连接和回复顺序',()=>{
  const original = reachabilitySnapshot(index,checks)
  assert.deepEqual(summary,original.summary)
  assert.deepEqual(progress,original.progress)
  assert.deepEqual(progress,{unchecked:1,queued:1,running:1})
  assert.deepEqual(summary.all,{count:3,percent:100})
  for (const key of ['reachable','unreachable','unknown']) {
    assert.deepEqual(summary[key],{count:1,percent:33})
  }
  assert.deepEqual(ids(filter().matches),[...index.keys()])
  assert.deepEqual([...checks.keys()],['run','err','bad','removed','wait','ok'])
})

test('状态与大小写、首尾空白、目标端点、入口和错误摘要逐字段取交集',()=>{
  for (const [key,query,expected] of [
    ['all','  wEB  ',['new','ok','bad','run']],['unchecked','WeB',['new','run']],
    ['unchecked',' [2001:DB8::5]:2222 ',['new']],['unchecked','wait.INVALID:22',['wait']],
    ['reachable','edge a',['ok']],['unreachable','EDGE',['bad']],['unreachable','被拒绝',['bad']],
    ['unknown','检测失败',['err']],['unknown','EDGE',[]],['reachable','被拒绝',[]],
    ['all','Web 2ok',[]],['all','.*',[]],['all','隐藏分组',[]],['all','模拟异常原文',[]],
  ]) {
    assert.deepEqual(ids(filter(key,query).matches),expected,query)
    assert.deepEqual(filter(key,query).counts,counts)
  }
})

test('未检测含等待与检测中，复测不能搜索、显示或导出旧回复、时间和异常',()=>{
  const {matches} = filter('unchecked')
  assert.deepEqual(matches.map(r=>r.status),['unchecked','queued','running'])
  for (const row of matches) {
    assert.deepEqual(Object.keys(row).sort(),['checkedName','errorSummary','host','id','name','port','status'])
    assert.equal(row.checkedName+row.errorSummary,'')
  }
  for (const q of ['旧入口','旧错误','旧异常','987']) assert.deepEqual(filter('all',q).matches,[])
  assert.equal(reachabilityViewCsv(matches),header+
    'Web 10,2001:db8::5,2222,未检测,,,,,\r\n批处理,wait.invalid,22,等待检测,,,,,\r\nWeb 3,run.invalid,22,检测中,,,,,\r\n')
})

test('从已完成到排队、检测中再到新回复，原快照不变，当前条件自动匹配新状态',()=>{
  const updated = new Map(checks)
  for (const phase of ['queued','running']) {
    updated.set('ok',retry(phase))
    const view = reachabilityView(index,updated)
    assert.deepEqual(view.summary.all,{count:2,percent:100})
    assert.equal(view.summary.reachable.count,0)
    assert.deepEqual(ids(filterReachabilityRows(view.rows,'unchecked','web 2').matches),['ok'])
    assert.deepEqual(filterReachabilityRows(view.rows,'reachable','web 2').matches,[])
  }
  updated.set('ok',done(false,{latencyMs:23}))
  const after = reachabilityView(index,updated)
  assert.deepEqual(after.summary.unreachable,{count:2,percent:67})
  const sort = {column:'latencyMs',descending:false}
  assert.deepEqual(ids(filterReachabilityRows(after.rows,'unreachable','web',sort).matches),['bad','ok'])
  assert.deepEqual(ids(filter('reachable','web',sort).matches),['ok'])
})

test('零匹配清除两项保留排序，名称按数字段排列，缺失延迟和状态稳定置尾',()=>{
  for (const descending of [false,true]) {
    const sort = {column:'name',descending}
    const empty = filter('unknown','web',sort)
    assert.deepEqual(empty,{matches:[],counts})
    assert.equal(reachabilityViewCsv(empty.matches),header)
    assert.deepEqual(ids(filter('all','web',sort).matches),descending?['new','bad','run','ok']:['ok','run','bad','new'])
    assert.equal(filter('all','',sort).matches.length,6)
    for (const column of ['latencyMs','status']) {
      const first = descending?['bad','ok']:['ok','bad']
      assert.deepEqual(ids(filter('all','',{column,descending}).matches),[...first,'new','wait','err','run'])
    }
  }
  assert.deepEqual(ids(rows),[...index.keys()])
})

test('混合九列 CSV 与列表同序，保留 0 ms、跳板目标、UTC 和检测失败摘要',()=>{
  const {matches} = filter('all','web',{column:'name',descending:false})
  assert.equal(reachabilityViewCsv(matches),header+
    'Web 2,ok.invalid,22,可达,0,2026-12-30T12:34:56.789Z,,仅测跳板机,Edge A\r\n'+
    'Web 3,run.invalid,22,检测中,,,,,\r\n'+
    'Web 4,bad.invalid,22,不可达,17,2026-12-30T12:34:56.789Z,连接被拒绝,仅测跳板机,Edge A\r\n'+
    'Web 10,2001:db8::5,2222,未检测,,,,,\r\n')
  assert.equal(reachabilityViewCsv(filter('unknown').matches),header+
    'Worker,err.invalid,22,未知,,2026-12-30T12:34:56.789Z,检测失败,,\r\n')
})

test('全为已完成时，三键双向、各状态、关键词和 CSV 与原有流程逐字一致',()=>{
  const completed = reachabilitySnapshot(index,checks).rows
  for (const column of ['name','status','latencyMs']) for (const descending of [false,true]) {
    for (const key of ['all','reachable','unreachable','unknown']) for (const query of ['','WEB','edge','失败']) {
      const sort = {column,descending}
      const before = sortReachability(filterReachability(completed,key,query),sort)
      const after = filterReachabilityRows(completed,key,query,sort).matches
      assert.deepEqual(after,before)
      assert.equal(reachabilityViewCsv(after),reachabilityCsv(before))
    }
  }
})

test('空数组、空库和全部待检测时百分比为零，未检测连接仍可列出和导出',()=>{
  const empty = reachabilityView(new Map(),checks)
  for (const key of Object.keys(statusFilters)) {
    assert.deepEqual(filterReachabilityRows(empty.rows,key),{
      counts:{all:0,reachable:0,unreachable:0,unknown:0,unchecked:0},matches:[],
    })
  }
  assert.equal(reachabilityViewCsv([]),header)
  const cold = reachabilityView(index,new Map())
  for (const group of Object.values(cold.summary)) assert.deepEqual(group,{count:0,percent:0})
  const result = filterReachabilityRows(cold.rows,'unchecked')
  assert.equal(result.counts.unchecked,index.size)
  assert.deepEqual(ids(result.matches),[...index.keys()])
  assert.equal(reachabilityViewCsv(result.matches).split('\r\n').length,index.size+2)
})

test('同名同地址按 ID 分开，未检测和已完成行的 CSV 都转义引号、换行及公式前缀',()=>{
  for (const prefix of ['=','+','-','@','＝','＋','－','＠',' \u200B=','\u0001＋','\t','\r','\n']) {
    const name = prefix+'甲,"乙"\r\n丙'
    const pair = saved(profile('a',name,'@host'),profile('b',name,'@host'))
    const view = reachabilityView(pair,new Map([['b',done(true)]]))
    const result = filterReachabilityRows(view.rows,'all','乙')
    assert.deepEqual(result.counts,{all:2,reachable:1,unreachable:0,unknown:0,unchecked:1})
    const cells = '"\''+prefix+'甲,""乙""\r\n丙",\'@host,22,'
    assert.equal(reachabilityViewCsv(result.matches),header+cells+'未检测,,,,,\r\n'+
      cells+'可达,0,2026-12-30T12:34:56.789Z,,仅测跳板机,Edge A\r\n')
  }
})

test('异常检测阶段归未检测，已完成但标志无效归未知，不读取旧回复或错误原文',()=>{
  for (const value of [undefined,null,0,1,NaN,'false','done!','__proto__','constructor','toString',{},[]]) {
    const malformed = new Map([['a',retry(value)],['b',done(value,{message:'旧错误'})]])
    const view = reachabilityView(saved(profile('a'),profile('b')),malformed)
    assert.deepEqual(view.progress,{unchecked:1,queued:0,running:0})
    assert.deepEqual(view.summary.unknown,{count:1,percent:100})
    assert.deepEqual(view.rows.map(row=>row.status),['unchecked','unknown'])
    assert.equal(reachabilityViewCsv(view.rows).includes('旧'),false)
  }
})

test('异常行状态不会写入计数键，异常筛选值回退到全部并保留关键词',()=>{
  for (const status of [undefined,null,NaN,1,false,'all','other','__proto__','constructor','toString',{},[]]) {
    const result = filterReachabilityRows([{...rows[1],status}],'unknown')
    assert.deepEqual(result.counts,{all:1,reachable:0,unreachable:0,unknown:1,unchecked:0})
    assert.equal(result.matches[0].status,'unknown')
    assert.equal(result.matches[0].latencyMs,undefined)
    assert.deepEqual(filter(status,'WEB'),filter('all','WEB'))
  }
})

test('直接传入携带旧回复的未完成行，筛选和排序也只使用当前目标信息',()=>{
  const stale = ['unchecked','queued','running'].map((status,i)=>Object.freeze({...rows[3],id:String(i),status}))
  for (const q of ['Edge A','被拒绝']) assert.deepEqual(filterReachabilityRows(stale,'all',q).matches,[])
  const {matches} = filterReachabilityRows(stale,'unchecked','Web',{column:'latencyMs',descending:true})
  assert.deepEqual(ids(matches),['0','1','2'])
  assert.ok(matches.every(row=>row.time===undefined && row.latencyMs===undefined && row.isJump===undefined))
  assert.ok(stale.every(row=>row.latencyMs===17))
})

test('2,048 条交错数据按未检测状态和关键词匹配，四位数计数与滚动区外 CSV 完整',()=>{
  const many = new Map()
  const complete = new Map()
  for (let i=0;i<2048;i++) {
    const id = String(i)
    many.set(id,profile(id,'Web '+id))
    if (i%2) complete.set(id,done(true))
  }
  const view = reachabilityView(many,complete)
  const result = filterReachabilityRows(view.rows,'unchecked','web',{column:'name',descending:true})
  assert.deepEqual(result.counts,{all:2048,reachable:1024,unreachable:0,unknown:0,unchecked:1024})
  const expected = Array.from({length:1024},(_,i)=>String(2046-2*i))
  assert.deepEqual(ids(result.matches),expected)
  assert.deepEqual(reachabilityViewCsv(result.matches).split('\r\n').slice(1,-1),expected.map(id=>
    'Web '+id+','+id+'.invalid,22,未检测,,,,,'))
})
