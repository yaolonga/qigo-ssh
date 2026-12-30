import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { quickMatches, sortServers } from '../src/connectionList.ts'

// Node 22 needs the .ts suffix for the extensionless import resolved by Vite.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./connectionList'?'./connectionList.ts':id,ctx) }"
))
const {quickConnectMatches,quickConnectSummary} = await import('../src/quickConnectSummary.ts')

const server = (id,group,fields={})=>Object.freeze({
  id,name:id,group,username:'demo',host:id+'.example.invalid',port:22,tags:[],...fields,
})
const prod = server('prod','生产',{name:'Database 01',username:'Admin',tags:['主库'],favorite:true,lastUsedAt:200})
const stage = server('stage','测试',{name:'Database 01',username:'Admin',tags:['副本'],favorite:true})
const web = server('web','生产',{name:'Web 02',host:'2001:db8::5',port:2222,lastUsedAt:0})
const dev = server('dev','',{name:'Sandbox',lastUsedAt:null})
const rows = Object.freeze([prod,stage,web,dev])
const openIds = new Set(['prod','dev','unknown'])

test('空列表的五项计数为零，没有虚构分组或匹配',()=>{
  assert.deepEqual(quickConnectSummary([],openIds),{total:0,favorites:0,opened:0,used:0,groups:[]})
  assert.deepEqual(quickConnectMatches([],'',''),[])
  assert.deepEqual(quickConnectMatches([],'主库','group:生产'),[])
})

test('完整列表按首次出现顺序合并交错分组，收藏、已打开和使用记录可重叠',()=>{
  assert.deepEqual(quickConnectSummary(rows,openIds),{
    total:4,favorites:2,opened:2,used:2,
    groups:[
      {value:'group:生产',label:'生产'},
      {value:'group:测试',label:'测试'},
      {value:'group:',label:'未分组'},
    ],
  })
})

test('已打开只计入列表内的连接，切换标签状态不影响收藏和最近使用',()=>{
  const closed = quickConnectSummary(rows,new Set())
  assert.equal(closed.opened,0)
  const tabs = new Set(['prod','prod','web','stage','unknown'])
  assert.deepEqual(quickConnectSummary(rows,tabs),{...closed,opened:3})
  assert.equal(tabs.size,4)
})

test('仅收藏标记为真时计数，取消收藏不改变其他汇总项',()=>{
  const list = [prod,{...stage,favorite:false},web,dev]
  const summary = quickConnectSummary(list,openIds)
  assert.equal(summary.favorites,1)
  const updated = [{...prod,favorite:false},...list.slice(1)]
  assert.deepEqual(quickConnectSummary(updated,openIds),{...summary,favorites:0})
})

test('最近使用与行内时间口径一致，零值和未来时间有效，空值和非有限值无效',()=>{
  const times = [0,1,Date.UTC(2100,0,1),null,undefined,NaN,Infinity,-Infinity]
  const list = times.map((lastUsedAt,i)=>server('time'+i,'时钟',{lastUsedAt}))
  assert.equal(quickConnectSummary(list,new Set()).used,3)
})

test('缺失分组和空分组合并，用户命名的未分组独立显示和筛选',()=>{
  const missing = server('legacy')
  const named = server('named','未分组')
  const list = [missing,named,dev]
  assert.deepEqual(quickConnectSummary(list,new Set()).groups,[
    {value:'group:',label:'未分组'},
    {value:'group:未分组',label:'未分组（自定义）'},
  ])
  assert.deepEqual(quickConnectMatches(list,'','group:'),[missing,dev])
  assert.deepEqual(quickConnectMatches(list,'自定义','group:未分组'),[named])
  assert.deepEqual(quickConnectMatches(list,'自定义','group:'),[])
})

test('分组精确区分大小写、内部空格和保留文案，全部分组与实际组名不冲突',()=>{
  const names = ['Ops','ops','Ops Team','全部分组','group:']
  const list = names.map((name,i)=>server('row'+i,name))
  const {groups} = quickConnectSummary(list,new Set())
  assert.deepEqual(groups.map(g=>g.label),names)
  groups.forEach((g,i)=>assert.deepEqual(quickConnectMatches(list,'',g.value),[list[i]]))
  assert.deepEqual(quickConnectMatches(list,'',''),list)
})

test('全部分组复用原搜索规则，包括空白、缩写、跨字段多词、标签和 IPv6 端口',()=>{
  for (const query of ['','   ','dB01','生产 aDmIn','副本','[2001:db8::5]:2222','未分组','无结果']) {
    assert.deepEqual(quickConnectMatches(rows,query,''),quickMatches(rows,query),query)
  }
})

test('分组和关键词取交集，组内仍按原规则匹配多个词',()=>{
  assert.deepEqual(quickConnectMatches(rows,'  dB01   aDMIN  ','group:生产'),[prod])
  assert.deepEqual(quickConnectMatches(rows,'DB01 副本','group:测试'),[stage])
  assert.deepEqual(quickConnectMatches(rows,'[2001:db8::5]:2222','group:生产'),[web])
  assert.deepEqual(quickConnectMatches(rows,'未分组 sand','group:'),[dev])
})

test('零匹配和已消失的分组不回退到其他连接，清除分组后保留关键词',()=>{
  assert.deepEqual(quickConnectMatches(rows,'副本','group:生产'),[])
  assert.deepEqual(quickConnectMatches(rows,'','group:已移除'),[])
  assert.deepEqual(quickConnectMatches(rows,'副本',''),[stage])
  assert.deepEqual(quickConnectMatches(rows,'不存在',''),[])
})

test('筛选保留收藏、时间和同名并列顺序，不修改输入或全量汇总',()=>{
  const twin = server('twin','生产',{name:web.name,lastUsedAt:0})
  const recent = server('recent','生产',{lastUsedAt:300})
  const ranked = Object.freeze(sortServers([twin,dev,stage,web,recent,prod]))
  const before = quickConnectSummary(ranked,openIds)
  for (const query of ['   ','生产']) {
    const matches = quickConnectMatches(ranked,query,'group:生产')
    assert.deepEqual(matches,[prod,recent,twin,web])
    assert.equal(matches[0],prod)
  }
  assert.deepEqual(quickConnectMatches(ranked,'无匹配','group:生产'),[])
  assert.deepEqual(ranked,[prod,stage,recent,twin,web,dev])
  assert.deepEqual(quickConnectSummary(ranked,openIds),before)
})
