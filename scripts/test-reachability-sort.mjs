import assert from 'node:assert/strict'
import test from 'node:test'
import {filterReachability,reachabilityCsv,reachabilitySnapshot} from '../src/reachabilityExport.ts'
import {nextSort,sortReachability} from '../src/reachabilitySort.ts'

const columns = ['latencyMs','name','status']
const ids = rows=>rows.map(row=>row.id)
const ordered = (rows,column,descending=false)=>ids(sortReachability(rows,{column,descending}))
const row = (id,patch={})=>Object.freeze({
  id,name:'节点'+id,host:id+'.invalid',port:22,status:'reachable',latencyMs:12,
  checkedName:'入口'+id,errorSummary:'',...patch,
})
const rows = Object.freeze([
  row('10',{latencyMs:2,status:'unreachable'}),
  row('7',{latencyMs:undefined,status:'unknown'}),
  row('2',{latencyMs:10}),
  row('1',{latencyMs:0}),
  row('4',{latencyMs:2,status:'unreachable'}),
])

test('默认和恢复排序保留匹配顺序，三键双向均只重排副本',()=>{
  const original = ['10','7','2','1','4']
  const filtered = Object.freeze(filterReachability(rows,'unreachable',''))
  assert.deepEqual(ids(sortReachability(rows)),original)
  for (const column of columns) {
    for (const descending of [false,true]) {
      const result = sortReachability(rows,{column,descending})
      assert.notEqual(result,rows)
      assert.deepEqual(ids(result).sort(),[...original].sort())
      assert.ok(result.every(item=>rows.includes(item)))
      sortReachability(filtered,{column,descending})
    }
  }
  assert.deepEqual(ids(sortReachability(rows,null)),original)
  assert.deepEqual(ids(sortReachability(filtered,null)),['10','4'])
})

test('首次选择和换键从升序开始，重复选择只切换当前方向',()=>{
  for (const column of columns) {
    const asc = Object.freeze(nextSort(null,column))
    const desc = nextSort(asc,column)
    assert.deepEqual(asc,{column,descending:false})
    assert.deepEqual(desc,{column,descending:true})
    assert.deepEqual(nextSort(desc,column),asc)
    for (const other of columns.filter(key=>key!==column)) {
      assert.deepEqual(nextSort(desc,other),{column:other,descending:false})
    }
  }
})

test('延迟按毫秒数值排列，保留 0 和不可达耗时，同值按输入顺序，缺失置尾',()=>{
  assert.deepEqual(ordered(rows,'latencyMs'),['1','10','4','2','7'])
  assert.deepEqual(ordered(rows,'latencyMs',true),['2','10','4','1','7'])
})

test('缺失、非数字、非有限、负值、非整数和不安全整数在两个方向都稳定置尾',()=>{
  const invalid = [undefined,null,'0',false,NaN,Infinity,-Infinity,-1,0.5,Number.MAX_SAFE_INTEGER+1]
    .map((latencyMs,i)=>row('bad'+i,{latencyMs}))
  const mixed = [invalid[0],row('max',{latencyMs:Number.MAX_SAFE_INTEGER}),...invalid.slice(1),row('zero',{latencyMs:0})]
  assert.deepEqual(ordered(mixed,'latencyMs'),['zero','max',...ids(invalid)])
  assert.deepEqual(ordered(mixed,'latencyMs',true),['max','zero',...ids(invalid)])
})

test('名称取连接名，按数字段自然排序，已完成但状态未知的连接仍可按名称定位',()=>{
  assert.deepEqual(ordered(rows,'name'),['1','2','4','7','10'])
  assert.deepEqual(ordered(rows,'name',true),['10','7','4','2','1'])
  const jump = [
    row('a',{name:'Web10',checkedName:'Edge1',isJump:true}),
    row('z',{name:'Web2',checkedName:'Edge2',isJump:true}),
  ]
  assert.deepEqual(ordered(jump,'name'),['z','a'])
  assert.deepEqual(ordered(jump,'name',true),['a','z'])
})

test('空白、缺失或非字符串名称双向置尾，不更改名称原文',()=>{
  const invalid = ['', ' \t　', null, undefined, 3].map((name,i)=>row('bad'+i,{name}))
  const mixed = [...invalid,row('2'),row('1')]
  assert.deepEqual(ordered(mixed,'name'),['1','2',...ids(invalid)])
  assert.deepEqual(ordered(mixed,'name',true),['2','1',...ids(invalid)])
})

test('状态升序为可达、不可达、未知，降序只反转前两组，组内保留原序',()=>{
  assert.deepEqual(ordered(rows,'status'),['2','1','10','4','7'])
  assert.deepEqual(ordered(rows,'status',true),['10','4','2','1','7'])
})

test('未知、未检测和异常状态均双向置尾，状态排序不依赖延迟',()=>{
  const invalid = ['unknown','unchecked',undefined,null,'other','toString'].map((status,i)=>row('bad'+i,{status}))
  const mixed = [...invalid,row('ok',{latencyMs:undefined}),row('fail',{status:'unreachable',latencyMs:0})]
  assert.deepEqual(ordered(mixed,'status'),['ok','fail',...ids(invalid)])
  assert.deepEqual(ordered(mixed,'status',true),['fail','ok',...ids(invalid)])
})

test('防御性输入中未检测或状态不合法的行即使携带旧耗时也始终排最后',()=>{
  const pending = ['unchecked','queued','running',undefined].map((status,i)=>row('old'+i,{status,latencyMs:0}))
  const mixed = [pending[0],row('valid'),...pending.slice(1)]
  for (const column of columns) {
    assert.deepEqual(ordered(mixed,column),['valid',...ids(pending)])
    assert.deepEqual(ordered(mixed,column,true),['valid',...ids(pending)])
  }
})

test('三键并列保留输入次序，不按 ID、地址或到达时间重排，同名连接各自保留',()=>{
  const tied = ['z','a','b'].map((id,i)=>row(id,{name:'同名',time:new Date(3-i)}))
  for (const column of columns) {
    for (const descending of [false,true]) {
      assert.deepEqual(ordered(tied,column,descending),['z','a','b'])
      assert.deepEqual(ordered([...tied].reverse(),column,descending),['b','a','z'])
    }
  }
})

test('2,048 行中数字段等价的名称双向保持交错次序，CSV 包含滚动区外的全部匹配行',()=>{
  const names = ['节点02','节点10','节点2','节点1']
  const many = Object.freeze(Array.from({length:2048},(_,i)=>row(String(i),{name:names[i%4]})))
  const first = many.filter(r=>r.name==='节点1')
  const middle = many.filter(r=>r.name==='节点02' || r.name==='节点2')
  const last = many.filter(r=>r.name==='节点10')
  for (const descending of [false,true]) {
    const expected = descending ? [...last,...middle,...first] : [...first,...middle,...last]
    const sorted = sortReachability(many,{column:'name',descending})
    assert.deepEqual(ids(sorted),ids(expected))
    const hosts = reachabilityCsv(sorted).split('\r\n').slice(1,-1).map(line=>line.split(',')[1])
    assert.deepEqual(hosts,expected.map(r=>r.host))
  }
})

test('空数组、零匹配和单行都可恢复原序和双向排序',()=>{
  for (const input of [[],filterReachability(rows,'unknown','不存在'),[rows[1]]]) {
    assert.deepEqual(sortReachability(input,null),input)
    for (const column of columns) {
      assert.deepEqual(ordered(input,column),ids(input))
      assert.deepEqual(ordered(input,column,true),ids(input))
    }
  }
})

const done = (latencyMs,patch={})=>({
  phase:'done',result:{reachable:true,isJump:false,checkedName:'入口',latencyMs,...patch},
})
const refused = {reachable:false,message:'连接被拒绝'}
const index = new Map(rows.map(profile=>[profile.id,profile]))

test('未检测、排队和复测中的旧值只计进度，新回复沿用排序，原序按连接索引',()=>{
  const checks = new Map([
    ['4',done(9)],['2',{...done(0),phase:'running'}],['10',{...done(1),phase:'queued'}],['1',done(5)],
  ])
  const before = reachabilitySnapshot(index,checks)
  assert.deepEqual(before.progress,{unchecked:1,queued:1,running:1})
  const sort = nextSort(null,'latencyMs')
  assert.deepEqual(ids(sortReachability(before.rows,sort)),['1','4'])
  checks.set('2',done(8,refused))
  checks.set('10',done(8))
  const after = reachabilitySnapshot(index,checks)
  assert.deepEqual(ids(sortReachability(after.rows,sort)),['1','10','2','4'])
  assert.deepEqual(ids(sortReachability(after.rows,null)),['10','2','1','4'])
  assert.deepEqual(after.summary.reachable,{count:3,percent:75})
  assert.deepEqual(ids(before.rows),['1','4'])
})

test('状态与入口搜索取交集，排序不改全量汇总，CSV 按匹配顺序保留目标、跳板与 0 ms',()=>{
  const jump = {...refused,isJump:true,checkedName:'Edge A'}
  const {rows,summary} = reachabilitySnapshot(index,new Map([
    ['1',done(1,{isJump:true,checkedName:'Edge A'})],['4',done(0,jump)],['2',done(2,refused)],
    ['7',{phase:'done',failure:'模拟异常原文'}],['10',done(19,jump)],
  ]))
  const matches = filterReachability(rows,'unreachable',' eDgE ')
  assert.deepEqual(ids(matches),['10','4'])
  const sorted = sortReachability(matches,nextSort(null,'latencyMs'))
  assert.deepEqual(ids(sorted),['4','10'])
  assert.deepEqual(reachabilityCsv(sorted).split('\r\n').slice(1),[
    '节点4,4.invalid,22,不可达,0,,连接被拒绝,仅测跳板机,Edge A',
    '节点10,10.invalid,22,不可达,19,,连接被拒绝,仅测跳板机,Edge A','',
  ])
  assert.deepEqual(summary,{
    all:{count:5,percent:100},reachable:{count:1,percent:20},
    unreachable:{count:3,percent:60},unknown:{count:1,percent:20},
  })
  assert.deepEqual(ids(rows),['10','7','2','1','4'])
})

test('三键双向均按列表顺序写出全部已完成结果，未知行无延迟，排除异常原文',()=>{
  const {rows} = reachabilitySnapshot(index,new Map([
    ['7',{phase:'done',failure:'模拟异常原文'}],['4',done(7)],['1',done(1,refused)],['2',done(0)],
  ]))
  for (const column of columns) {
    for (const descending of [false,true]) {
      const sorted = sortReachability(rows,{column,descending})
      const csv = reachabilityCsv(sorted)
      assert.deepEqual(csv.split('\r\n').slice(1,-1).map(line=>line.split(',')[0]),sorted.map(r=>r.name))
      assert.ok(csv.includes('节点7,7.invalid,22,未知,,,检测失败,,\r\n'))
      assert.ok(!csv.includes('模拟异常原文'))
    }
  }
})
