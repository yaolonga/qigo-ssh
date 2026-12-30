import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { sortServers } from '../src/connectionList.ts'
import { sortQuickConnect } from '../src/quickConnectSort.ts'

// Resolve the two extensionless imports the same way as Vite.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(['./quickConnectSummary','./connectionList'].includes(id)?id+'.ts':id,ctx) }"
))
const { quickConnectMatches, quickConnectSummary } = await import('../src/quickConnectSummary.ts')
const { filterQuickConnect, quickConnectScopes } = await import('../src/quickConnectFilter.ts')

const server = (id,name,group,extra={})=>Object.freeze({
  id,name,group,username:'Admin',host:id+'.example.invalid',port:22,tags:['华东'],...extra,
})
const main = server('main','Database 10','Ops',{favorite:true,lastUsedAt:50})
const mirror = server('mirror','Database 02','ops',{favorite:true})
const replica = server('replica','Database 2','Ops',{favorite:false,lastUsedAt:100})
const custom = server('custom','Backup','未分组',{lastUsedAt:10})
const web = server('web','Web 01','',{host:'2001:db8::1',port:2222,lastUsedAt:0})
const cold = server('cold','Database 01','Ops',{lastUsedAt:null})
const ranked = Object.freeze(sortServers([cold,web,custom,replica,mirror,main]))
const openIds = new Set(['main','custom','cold','unknown'])
const filter = (scope,query='',group='')=>filterQuickConnect(ranked,openIds,scope,query,group)
const counts = (rows,ids)=>quickConnectScopes(quickConnectSummary(rows,ids)).map(s=>s.count)

test('空库的范围计数均为零，外部标签和筛选条件不会产生结果',()=>{
  assert.deepEqual(counts([],openIds),[0,0,0,0])
  for (const scope of ['all','favorites','opened','used']) {
    assert.deepEqual(filterQuickConnect([],openIds,scope,'',''),[])
    assert.deepEqual(filterQuickConnect([],openIds,scope,'db','group:Ops'),[])
  }
})

test('范围选项按全库计数，同一连接同时计入收藏、已打开和最近使用过',()=>{
  const options = quickConnectScopes(quickConnectSummary(ranked,openIds))
  assert.deepEqual(options,[
    {value:'all',label:'全部连接',count:6},
    {value:'favorites',label:'收藏',count:2},
    {value:'opened',label:'已打开',count:3},
    {value:'used',label:'最近使用过',count:4},
  ])
  for (const {value,count} of options) {
    const rows = filter(value)
    assert.equal(rows.length,count)
    assert.equal(rows[0],main)
  }
})

test('全部范围保留默认排名、精确分组和原有搜索行为',()=>{
  assert.deepEqual(filter('all'),[main,mirror,replica,custom,web,cold])
  for (const query of ['  ','db01','华东 ADMIN','未分组','[2001:db8::1]:2222','不存在']) {
    for (const group of ['','group:Ops','group:ops','group:','group:已移除']) {
      assert.deepEqual(filter('all',query,group),quickConnectMatches(ranked,query,group))
    }
  }
})

test('收藏排除未标记和已取消的连接，和打开状态、使用时间无关',()=>{
  assert.deepEqual(filter('favorites'),[main,mirror])
  const changed = [Object.freeze({...main,favorite:false}),mirror,replica,cold]
  assert.deepEqual(filterQuickConnect(changed,openIds,'favorites','',''),[mirror])
  assert.deepEqual(counts(changed,openIds),[4,1,2,2])
})

test('已打开只按当前 ID 集合取已保存连接，排除失效 ID 和重复标签',()=>{
  assert.deepEqual(filter('opened'),[main,custom,cold])
  const ids = new Set(['replica','replica','unknown'])
  assert.deepEqual(filterQuickConnect(ranked,ids,'opened','',''),[replica])
  assert.deepEqual(counts(ranked,ids),[6,2,1,4])
  ids.delete('replica')
  assert.deepEqual(filterQuickConnect(ranked,ids,'opened','',''),[])
  assert.deepEqual(counts(ranked,ids),[6,2,0,4])
  assert.deepEqual([...openIds],['main','custom','cold','unknown'])
})

test('最近使用过只接受有限数，含零、负数和未来时间，不转换空值或字符串',()=>{
  const times = [null,0,NaN,Infinity,-Infinity,undefined,'0',-1,Date.UTC(2100,0,1)]
  const rows = times.map((lastUsedAt,i)=>server(String(i),'测试','',{lastUsedAt}))
  const used = filterQuickConnect(rows,openIds,'used','','')
  assert.deepEqual(used,[rows[1],rows[7],rows[8]])
  assert.deepEqual(counts(rows,openIds),[9,0,0,3])
  assert.deepEqual(filter('used'),[main,replica,custom,web])
})

test('范围、区分大小写的分组和跨字段多词搜索必须在同一行匹配',()=>{
  const query = '  dB  aDmIN   华东 '
  assert.deepEqual(filter('all',query,'group:Ops'),[main,replica,cold])
  assert.deepEqual(filter('favorites',query,'group:Ops'),[main])
  assert.deepEqual(filter('favorites',query,'group:ops'),[mirror])
  assert.deepEqual(filter('opened',query,'group:Ops'),[main,cold])
  assert.deepEqual(filter('used',query,'group:Ops'),[main,replica])
  assert.deepEqual(filter('used','db01','group:Ops'),[])
  assert.deepEqual(filter('opened',query,'group:已移除'),[])
})

test('空分组与自定义未分组相互独立，支持 IPv6 地址及端口',()=>{
  const legacy = server('legacy','旧记录',undefined,{lastUsedAt:0})
  const matches = group=>filterQuickConnect([legacy,...ranked],openIds,'used','未分组',group)
  assert.deepEqual(matches('group:'),[legacy,web])
  assert.deepEqual(matches('group:未分组'),[custom])
  assert.deepEqual(filter('used','admin@[2001:db8::1]:2222','group:'),[web])
  assert.deepEqual(filter('opened','未分组','group:'),[])
})

test('零匹配时只清范围或只清分组，保留关键词和另一条件',()=>{
  assert.deepEqual(filter('opened','db','group:ops'),[])
  assert.deepEqual(filter('all','db','group:ops'),[mirror])
  assert.deepEqual(filter('opened','db',''),[main,cold])
  assert.deepEqual(filter('all','不存在','group:ops'),[])
})

test('排序和恢复只使用范围内的行，零匹配与换序都不改变全量计数和组序',()=>{
  const summary = quickConnectSummary(ranked,openIds)
  assert.deepEqual(summary.groups.map(g=>g.value),['group:Ops','group:ops','group:未分组','group:'])
  const rows = Object.freeze(filter('used'))
  assert.deepEqual(sortQuickConnect(rows,{column:'name',descending:false}),[custom,replica,main,web])
  assert.deepEqual(sortQuickConnect(rows,{column:'name',descending:true}),[web,main,replica,custom])
  for (const descending of [true,false]) {
    const sorted = sortQuickConnect(rows,{column:'group',descending})
    assert.equal(sorted.at(-1),web)
    assert.deepEqual(sorted.filter(p=>p.group==='Ops'),[main,replica])
  }
  assert.deepEqual(sortQuickConnect(rows,null),[main,replica,custom,web])
  assert.deepEqual(filter('favorites','不存在','group:'),[])
  assert.deepEqual(quickConnectSummary(ranked,openIds),summary)
  assert.deepEqual(counts(ranked,openIds),[6,2,3,4])
})

test('2,048 条交错连接中保留原对象和并列行顺序，计数覆盖所有分组',()=>{
  const rows = Object.freeze(Array.from({length:2048},(_,i)=>
    server(String(i),'同名',i%2?'A':'B',{favorite:i%4===0,lastUsedAt:i%8===0?0:null})))
  const ids = new Set(rows.filter((_,i)=>i%3===0).map(p=>p.id))
  const matches = filterQuickConnect(rows,ids,'opened','同名','group:A')
  const expected = rows.filter((_,i)=>i%6===3)
  assert.equal(matches.length,341)
  for (const descending of [false,true]) {
    const sorted = sortQuickConnect(matches,{column:'name',descending})
    sorted.forEach((p,i)=>assert.equal(p,expected[i]))
  }
  assert.deepEqual(counts(rows,ids),[2048,512,683,256])
})
