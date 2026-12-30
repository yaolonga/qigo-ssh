import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { filterReachabilityBands } from '../src/reachabilityBands.ts'

// Match Vite's resolution for the view and summary under Node's type stripping.
register('data:text/javascript,'+encodeURIComponent(`
  export function resolve(id,ctx,next) {
    if (['./reachabilityExport','./reachabilitySort','./reachabilityBands'].includes(id)) id+='.ts'
    return next(id,ctx)
  }
`))
const {reachabilityView,filterReachabilityRows,reachabilityViewCsv} = await import('../src/reachabilityFilter.ts')
const {reachabilitySummary,expiredReachabilityCount,expiryMinutes} = await import('../src/reachabilitySummary.ts')

const now = Date.parse('2026-12-30T00:02:00.000Z')
const ago = ms=>new Date(now-ms)
const profile = (id,name=id,host=id+'.invalid')=>({id,name,host,port:22})
const saved = (...profiles)=>new Map(profiles.map(p=>[p.id,p]))
const done = (latencyMs,reachable=true,time=ago(0))=>({
  phase:'done',time,result:{latencyMs,reachable,checkedName:'入口 A',isJump:true,message:reachable?'可达':'连接被拒绝'},
})
const viewOf = (...checks)=>{
  const ids = checks.map((_,i)=>String(i))
  return reachabilityView(saved(...ids.map(id=>profile(id))),new Map(ids.map((id,i)=>[id,checks[i]])))
}
const measure = (...values)=>reachabilitySummary(viewOf(...values.map(value=>done(value))))
const counts = ({statuses})=>Object.fromEntries(Object.entries(statuses).map(([key,v])=>[key,v.count]))

test('空库忽略已删除连接，计数和可达率为零，延迟及最慢目标未知',()=>{
  const view = reachabilityView(new Map(),new Map([['removed',done(999,true,ago(600_000))]]))
  assert.deepEqual(reachabilitySummary(view),{
    completed:0,statuses:{
      all:{count:0},reachable:{count:0,percent:0},unreachable:{count:0,percent:0},
      unknown:{count:0,percent:0},unchecked:{count:0},
    },
    sampleCount:0,medianMs:null,p95Ms:null,slowest:null,
  })
  assert.equal(expiredReachabilityCount(view.rows,now),0)
})

test('未发起、排队和检测中只计入未检测，不沿用复测前的时间或耗时',()=>{
  const old = done(800,false,ago(900_000))
  const view = viewOf(undefined,{...old,phase:'queued'},{...old,phase:'running'},{...old,phase:'invalid'})
  const summary = reachabilitySummary(view)
  assert.deepEqual(view.progress,{unchecked:2,queued:1,running:1})
  assert.deepEqual(counts(summary),{all:4,reachable:0,unreachable:0,unknown:0,unchecked:4})
  assert.equal(summary.statuses.reachable.percent,0)
  assert.equal(summary.sampleCount,0)
  assert.equal(summary.slowest,null)
  assert.equal(expiredReachabilityCount(view.rows,now),0)
})

test('仅按已完成数算可达率，未知也在分母，非布尔回复和原始异常都无延迟',()=>{
  const view = viewOf(done(9),done(16,false),done(990,'true'),{phase:'done',failure:'模拟异常原文'},undefined)
  const summary = reachabilitySummary(view)
  assert.equal(summary.completed,4)
  assert.deepEqual(counts(summary),{all:5,reachable:1,unreachable:1,unknown:2,unchecked:1})
  assert.equal(summary.statuses.reachable.percent,25)
  assert.equal(summary.statuses.unknown.percent,50)
  assert.equal(summary.sampleCount,2)
  assert.equal(summary.medianMs,12.5)
  assert.equal(summary.p95Ms,16)
  assert.doesNotMatch(JSON.stringify(summary),/模拟异常原文/)
})

test('可达率按现有规则四舍五入，八分之一为 13%，不因未检测稀释',()=>{
  const view = viewOf(done(0),...Array(7).fill(done(0,false)),undefined)
  const {statuses} = reachabilitySummary(view)
  assert.deepEqual(statuses.reachable,{count:1,percent:13})
  assert.deepEqual(statuses.unreachable,{count:7,percent:88})
  assert.equal(statuses.unchecked.count,1)
})

test('唯一有效样本为不可达 0 ms 时，中位数、P95 和最慢耗时都保留零',()=>{
  const summary = reachabilitySummary(viewOf(done(0,false),undefined,{phase:'done'}))
  assert.equal(summary.sampleCount,1)
  assert.equal(summary.medianMs,0)
  assert.equal(summary.p95Ms,0)
  assert.equal(summary.slowest.latencyMs,0)
  assert.equal(summary.slowest.status,'unreachable')
})

test('奇数中位数取中项，重复毫秒按连接各算一次，输入数组与保存顺序不变',()=>{
  const view = viewOf(done(100),done(2),done(2),done(9),done(0))
  view.rows.forEach(Object.freeze)
  Object.freeze(view.rows)
  const summary = reachabilitySummary(view)
  assert.equal(summary.sampleCount,5)
  assert.equal(summary.medianMs,2)
  assert.equal(summary.p95Ms,100)
  assert.deepEqual(view.rows.map(row=>row.latencyMs),[100,2,2,9,0])
})

test('偶数中位数保留半毫秒，失败耗时与可达耗时一起按数值排序',()=>{
  const summary = reachabilitySummary(viewOf(done(26),done(33,false),done(12),done(19)))
  assert.equal(summary.medianMs,22.5)
  assert.equal(summary.p95Ms,33)
  assert.equal(summary.slowest.id,'1')
  assert.equal(summary.statuses.reachable.percent,75)
})

test('P95 按升序序号向上取整，跨越 20 个样本的边界，不插值',()=>{
  for (const [length,expected] of [[19,19],[20,19],[21,20],[40,38],[100,95],[101,96]]) {
    const summary = measure(...Array.from({length},(_,i)=>length-i))
    assert.equal(summary.p95Ms,expected)
    assert.equal(summary.medianMs,(length+1)/2)
    assert.equal(summary.slowest.latencyMs,length)
  }
})

test('异常耗时不强转或补零，状态不丢失，无有效样本显示未知',()=>{
  const invalid = [undefined,null,-1,0.1,NaN,Infinity,-Infinity,2**53,'12','',true,{},[]]
  for (const reachable of [true,false]) {
    const view = viewOf(...invalid.map(value=>done(value,reachable)))
    const summary = reachabilitySummary(view)
    assert.equal(summary.statuses[reachable?'reachable':'unreachable'].count,invalid.length)
    assert.equal(summary.sampleCount,0)
    assert.equal(summary.medianMs,null)
    assert.equal(summary.p95Ms,null)
    assert.equal(summary.slowest,null)
    assert.equal(filterReachabilityBands(view.rows,'unknown').length,invalid.length)
  }
})

test('混合异常值与最大安全整数时仅有效延迟参与排名',()=>{
  const summary = measure(NaN,Number.MAX_SAFE_INTEGER,0,2**53,'42',100,-1)
  assert.equal(summary.sampleCount,3)
  assert.equal(summary.medianMs,100)
  assert.equal(summary.p95Ms,Number.MAX_SAFE_INTEGER)
  assert.equal(summary.slowest.latencyMs,Number.MAX_SAFE_INTEGER)
})

test('同名同地址不同 ID 分开计，重复 ID 只取最新检查，并列最慢按保存顺序取首条',()=>{
  const web = id=>profile(id,'Web','2001:db8::1')
  const view = reachabilityView(saved(web('b'),web('a'),web('b')),new Map([
    ['a',done(200)],['b',done(300)],['removed',done(900)],['b',done(200,false)],
  ]))
  const summary = reachabilitySummary(view)
  assert.equal(summary.sampleCount,2)
  assert.deepEqual(counts(summary),{all:2,reachable:1,unreachable:1,unknown:0,unchecked:0})
  assert.deepEqual(summary.slowest,{
    ...web('b'),latencyMs:200,status:'unreachable',isJump:true,checkedName:'入口 A',
  })
  const sorted = filterReachabilityRows(view.rows,'all','',{column:'latencyMs',descending:true})
  assert.equal(summary.slowest.id,sorted.matches[0].id)
})

test('跨午夜按毫秒差判断过期，恰好 5 分钟有效，多 1 ms 才过期',()=>{
  assert.equal(expiryMinutes,5)
  const {rows} = viewOf(done(123,true,ago(300_000)))
  assert.equal(expiredReachabilityCount(rows,now-1),0)
  assert.equal(expiredReachabilityCount(rows,now),0)
  assert.equal(expiredReachabilityCount(rows,now+1),1)
  assert.equal(expiredReachabilityCount(rows,now-300_001),0)
})

test('过期覆盖已完成的三种状态，无效延迟也可过期，过期不剔除样本',()=>{
  const time = ago(300_001)
  const view = viewOf(done(0,true,time),done(999,false,time),{phase:'done',time},done(-1,true,time),done(1))
  assert.equal(expiredReachabilityCount(view.rows,now),4)
  const summary = reachabilitySummary(view)
  assert.equal(summary.completed,5)
  assert.equal(summary.sampleCount,3)
  assert.equal(summary.medianMs,1)
  assert.equal(summary.slowest.latencyMs,999)
})

test('时间缺失、非法、在未来或当前时钟异常时不误报过期',()=>{
  const {rows} = viewOf({...done(1),time:undefined},done(2,true,new Date(NaN)),done(3,false,ago(-1)),done(4,true,'无效'))
  assert.equal(expiredReachabilityCount(rows,now),0)
  const old = viewOf(done(0,true,ago(900_000)))
  for (const clock of [NaN,Infinity,-Infinity,undefined]) assert.equal(expiredReachabilityCount(old.rows,clock),0)
})

test('复测使旧最慢目标和旧时间一起退出，返回后只纳入新结果',()=>{
  const old = done(800,false,ago(900_000))
  const current = done(7)
  assert.equal(reachabilitySummary(viewOf(old,current)).slowest.id,'0')
  for (const phase of ['queued','running']) {
    const view = viewOf({...old,phase},current)
    const summary = reachabilitySummary(view)
    assert.equal(summary.slowest.id,'1')
    assert.equal(summary.medianMs,7)
    assert.equal(summary.statuses.unchecked.count,1)
    assert.equal(expiredReachabilityCount(view.rows,now),0)
  }
  const view = viewOf(done(11),current)
  assert.equal(reachabilitySummary(view).medianMs,9)
  assert.equal(reachabilitySummary(view).statuses.reachable.percent,100)
  assert.equal(expiredReachabilityCount(view.rows,now),0)
})

test('状态、搜索、分档与排序只改变列表和九列 CSV，全量汇总在零匹配时也不变',()=>{
  const view = viewOf(done(20),done(99),done(300,false,ago(600_000)),done(12),undefined)
  const before = reachabilitySummary(view)
  const {matches,counts:all} = filterReachabilityRows(view.rows,'reachable',' 入口 a ',{column:'latencyMs',descending:true})
  const normal = filterReachabilityBands(matches,'normal')
  assert.deepEqual(counts(before),all)
  assert.deepEqual(normal.map(row=>row.id),['1','0'])
  assert.deepEqual(reachabilityViewCsv(normal).split('\r\n').slice(1,-1),[
    '1,1.invalid,22,可达,99,2026-12-30T00:02:00.000Z,,仅测跳板机,入口 A',
    '0,0.invalid,22,可达,20,2026-12-30T00:02:00.000Z,,仅测跳板机,入口 A',
  ])
  const empty = filterReachabilityBands(matches,'unreachable')
  assert.deepEqual(empty,[])
  assert.equal(reachabilityViewCsv(empty),reachabilityViewCsv([]))
  assert.deepEqual(reachabilitySummary(view),before)
  assert.equal(before.slowest.id,'2')
  assert.equal(before.medianMs,59.5)
  assert.equal(expiredReachabilityCount(view.rows,now),1)
})

test('2,048 个连接按全库聚合，CSV 只导出 1,024 条已排序的未检测连接',()=>{
  const view = viewOf(...Array.from({length:2048},(_,i)=>i%2 ? {phase:'running'} : done(i,i%4===0,ago(600_000))))
  const summary = reachabilitySummary(view)
  assert.deepEqual(counts(summary),{all:2048,reachable:512,unreachable:512,unknown:0,unchecked:1024})
  assert.equal(summary.medianMs,1023)
  assert.equal(summary.p95Ms,1944)
  assert.equal(summary.slowest.id,'2046')
  assert.equal(expiredReachabilityCount(view.rows,now),1024)
  const {matches} = filterReachabilityRows(view.rows,'unchecked','',{column:'name',descending:true})
  const lines = reachabilityViewCsv(matches).split('\r\n').slice(1,-1)
  assert.deepEqual(lines,Array.from({length:1024},(_,i)=>{
    const id = 2047-i*2
    return id+','+id+'.invalid,22,检测中,,,,,'
  }))
})
