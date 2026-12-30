import assert from 'node:assert/strict'
import test from 'node:test'
import { address, blank } from '../src/api.ts'
import { broadcastTargets } from '../src/broadcast.ts'
import { filterBroadcastTargets, updateVisibleSelection } from '../src/broadcastTargetFilter.ts'

const web = Object.freeze({...blank,id:'profile-web',name:'Web 北京',username:'Alice',host:'edge.example',port:2222,
  group:'fixture-group',tags:['fixture-tag']})
const db = Object.freeze({...blank,id:'profile-db',name:'数据库',username:'Bob',host:'2001:db8::ab'})
const tabs = Object.freeze([
  {id:'web-1',phase:'live',profile:web},
  {id:'opening',phase:'opening',profile:web},
  {id:'db-1',phase:'live',profile:db},
  {id:'closed',phase:'closed',profile:db},
  {id:'web-2',phase:'live',profile:web},
].map(Object.freeze))
const ids = rows=>rows.map(row=>row.id)
const filter = (query,checked=new Set(),rows=tabs)=>filterBroadcastTargets(rows,query,checked,address)
const actions = ['select','invert','clear']

test('空白筛选保留原标签顺序和禁用行，只提供在线会话给批量操作',()=>{
  for (const query of ['', ' \t　 ']) {
    const {visible,selectableIds,hiddenSelected} = filter(query,new Set(['db-1']))
    assert.deepEqual(visible,tabs)
    assert.deepEqual(selectableIds,['web-1','db-1','web-2'])
    assert.equal(hiddenSelected,0)
  }
})

test('连接名忽略大小写，保留同名、同端点的独立会话',()=>{
  for (const query of [' WEB ','eB','北京']) {
    const {visible,selectableIds} = filter(query)
    assert.deepEqual(ids(visible),['web-1','opening','web-2'])
    assert.deepEqual(selectableIds,['web-1','web-2'])
  }
})

test('端点使用显示的用户名、主机、端口和 IPv6 方括号',()=>{
  for (const query of ['alice','EDGE.EXAMPLE',':2222','ALICE@edge.example:2222']) {
    assert.deepEqual(filter(query).selectableIds,['web-1','web-2'])
  }
  for (const query of ['2001:DB8::ab','Bob@[2001:db8::ab]:22',']:22']) {
    assert.deepEqual(ids(filter(query).visible),['db-1','closed'])
  }
})

test('多个词可跨名称和端点，每个词都须在同一行中按字面匹配',()=>{
  assert.deepEqual(filter('  北\tEDGE　alice@  ').selectableIds,['web-1','web-2'])
  assert.deepEqual(filter('数据 WEB').visible,[])
  assert.deepEqual(filter('edge.*').visible,[])
  assert.deepEqual(filter('[').selectableIds,['db-1'])
})

test('不匹配会话 ID、连接 ID、阶段、分组、标签或其他文本',()=>{
  const rows = [{...tabs[0],command:'fixture-body'}]
  for (const query of ['web-1','profile-web','live','fixture-group','fixture-tag','fixture-body']) {
    assert.deepEqual(filter(query,new Set(),rows).visible,[])
  }
})

test('切换筛选和恢复全部只改变可见范围，单独统计隐藏的在线勾选',()=>{
  const checked = new Set(['web-2','db-1'])
  for (const [query,count] of [['北京',1],['数据库',1],['无匹配',2],['',0]]) {
    assert.equal(filter(query,checked).hiddenSelected,count)
    assert.deepEqual([...checked],['web-2','db-1'])
    assert.deepEqual(ids(broadcastTargets(tabs,checked).selected),['db-1','web-2'])
  }
})

test('全选可见只增加可见的在线会话，保留隐藏项，重复全选结果不变',()=>{
  const checked = new Set(['db-1','web-2'])
  const {selectableIds} = filter('web',checked)
  const next = updateVisibleSelection(checked,selectableIds,'select')
  assert.deepEqual(next,new Set(['web-1','web-2','db-1']))
  assert.deepEqual(updateVisibleSelection(next,selectableIds,'select'),next)
  assert.deepEqual([...checked],['db-1','web-2'])
})

test('反选可见逐会话交换选中状态，反选两次恢复',()=>{
  const checked = new Set(['web-1','db-1'])
  const {selectableIds} = filter('web',checked)
  const next = updateVisibleSelection(checked,selectableIds,'invert')
  assert.deepEqual(next,new Set(['web-2','db-1']))
  assert.deepEqual(updateVisibleSelection(next,selectableIds,'invert'),checked)
  assert.deepEqual([...checked],['web-1','db-1'])
})

test('清空可见勾选保留隐藏项，切换筛选后可继续单独清空',()=>{
  const checked = new Set(['web-1','db-1','web-2'])
  const next = updateVisibleSelection(checked,filter('web',checked).selectableIds,'clear')
  assert.deepEqual(next,new Set(['db-1']))
  assert.equal(filter('web',next).hiddenSelected,1)
  assert.deepEqual(updateVisibleSelection(next,filter('bob',next).selectableIds,'clear'),new Set())
  assert.deepEqual([...checked],['web-1','db-1','web-2'])
})

test('空列表没有可操作项，过期待剔除的会话不计入隐藏勾选',()=>{
  const checked = new Set(['removed'])
  const view = filter('',checked,[])
  assert.deepEqual(view,{visible:[],selectableIds:[],hiddenSelected:0})
  for (const action of actions) assert.deepEqual(updateVisibleSelection(checked,view.selectableIds,action),checked)
  assert.deepEqual(broadcastTargets([],checked).selected,[])
})

test('零匹配时三种操作均保留全部勾选，核对仍按完整标签顺序',()=>{
  const checked = new Set(['web-2','db-1','web-1'])
  const view = filter('无匹配',checked)
  assert.deepEqual(view,{visible:[],selectableIds:[],hiddenSelected:3})
  for (const action of actions) {
    const next = updateVisibleSelection(checked,view.selectableIds,action)
    assert.deepEqual([...next],[...checked])
    assert.deepEqual(ids(broadcastTargets(tabs,next).selected),['web-1','db-1','web-2'])
  }
})

test('仅匹配连接中或已断开行时不可操作，隐藏的在线勾选仍计数',()=>{
  const checked = new Set(['web-1'])
  const rows = [tabs[0],{...tabs[1],profile:db},tabs[3]]
  const view = filter('数据库',checked,rows)
  assert.deepEqual(ids(view.visible),['opening','closed'])
  assert.deepEqual(view.selectableIds,[])
  assert.equal(view.hiddenSelected,1)
  for (const action of actions) assert.deepEqual(updateVisibleSelection(checked,view.selectableIds,action),checked)
})

test('隐藏目标断开或被移除后退出核对，同连接重连不继承原勾选',()=>{
  const checked = new Set(['web-1','db-1','web-2'])
  const rows = [{...tabs[0],phase:'closed'},tabs[2],{...tabs[4],id:'web-new'}]
  assert.equal(filter('数据库',checked,rows).hiddenSelected,0)
  const {selected} = broadcastTargets(rows,checked)
  assert.deepEqual(ids(selected),['db-1'])
  assert.notEqual(selected.length,checked.size)
  const remaining = new Set(ids(selected))
  assert.equal(filter('web',remaining,rows).hiddenSelected,1)
  assert.deepEqual(ids(broadcastTargets(rows,remaining).selected),['db-1'])
})
