import assert from 'node:assert/strict'
import test from 'node:test'
import {serviceCsv,serviceSummary} from '../src/serviceExport.ts'
import {serviceList,serviceState,supportsJournal} from '../src/serviceList.ts'
import {nextServiceSort,sortServices} from '../src/serviceSort.ts'

function unit(name,active='active',sub='running',description='',load='loaded') {
  return Object.freeze({name:name+'.service',load,active,sub,description})
}

// A refresh may deliver the same units in a different order.
function checkOrder(rows,column,ascending,descending) {
  for (const input of [Object.freeze(rows),Object.freeze(rows.toReversed())]) {
    assert.deepEqual(sortServices(input,{column,descending:false},serviceState),ascending)
    assert.deepEqual(sortServices(input,{column,descending:true},serviceState),descending)
  }
}

test('首次点选和切换键均从升序开始，重复点击只反转当前键',()=>{
  for (const column of ['name','state']) {
    const asc = nextServiceSort(null,column)
    const desc = nextServiceSort(asc,column)
    assert.deepEqual(asc,{column,descending:false})
    assert.deepEqual(desc,{column,descending:true})
    assert.deepEqual(nextServiceSort(desc,column),asc)
    const other = column==='name' ? 'state' : 'name'
    for (const current of [asc,desc]) {
      assert.deepEqual(nextServiceSort(current,other),{column:other,descending:false})
    }
  }
})

test('默认和恢复默认保留快照原序，显式排序只重排匹配行的副本',()=>{
  const a = unit('a')
  const b = unit('b','failed','failed')
  const c = unit('c','inactive','dead')
  const snapshot = Object.freeze([c,a,b])
  const {matches} = serviceList(snapshot,'','all')
  Object.freeze(matches)
  assert.deepEqual(sortServices(matches,null,serviceState),[c,a,b])
  assert.deepEqual(sortServices(matches,nextServiceSort(null,'name'),serviceState),[a,b,c])
  assert.deepEqual(sortServices(matches,nextServiceSort(null,'state'),serviceState),[b,c,a])
  assert.deepEqual(sortServices(matches,null,serviceState),snapshot)
})

test('单元名忽略大小写，实例号和多个数字段逐段自然排序',()=>{
  const rows = ['alpha','Beta','node@2-2','NODE@2-10','Node@10-1'].map(name=>unit(name))
  checkOrder(rows,'name',rows,rows.toReversed())
})

test('数字段超过安全整数仍能区分相邻值',()=>{
  const a = unit('job-9007199254740992')
  const b = unit('job-9007199254740993')
  const c = unit('job-10000000000000000')
  checkOrder([b,c,a],'name',[a,b,c],[c,b,a])
})

test('大小写和前导零使自然序相同时，两个键的两个方向都按原始单元名升序回退',()=>{
  const a = unit('JOB-2')
  const b = unit('Job-2')
  const c = unit('job-02')
  const d = unit('job-2')
  for (const column of ['name','state']) checkOrder([c,b,d,a],column,[a,b,c,d],[a,b,c,d])
})

test('状态升序为失败、已停止、运行中、其他，降序反转，加载状态不参与',()=>{
  const failed = unit('z','failed','dead')
  const stopped = unit('y','inactive','dead','','masked')
  const running = unit('b')
  const once = unit('a','active','exited')
  checkOrder([running,failed,once,stopped],'state',
    [failed,stopped,running,once],[once,running,stopped,failed])
})

test('一次性和过渡状态同归其他，所有同组行在降序时也按单元名自然升序',()=>{
  const failed = [unit('sync-2','failed','failed'),unit('SYNC-10','failed','dead')]
  const other = [
    unit('job-2','reloading','running'),unit('job-3','activating','start'),
    unit('JOB-4','deactivating','stop'),unit('job-10','active','exited'),
  ]
  checkOrder([...other,...failed],'state',[...failed,...other],[...other,...failed])
})

test('未知和空活动状态仍计入其他，双向均在已知状态之后，组内按名称升序',()=>{
  const running = unit('web')
  const once = unit('setup','active','exited')
  const unknown = [unit('a-1','future','running'),unit('a-2','constructor','dead'),unit('a-10','','')]
  const rows = [...unknown,running,once]
  checkOrder(rows,'state',[running,once,...unknown],[once,running,...unknown])
  const {counts,matches} = serviceList(rows,'','other')
  assert.equal(counts.other,4)
  checkOrder(matches,'state',[once,...unknown],[once,...unknown])
})

test('完全相同的排序值保留输入顺序，不用描述打破平局',()=>{
  const rows = Object.freeze([unit('job','failed','failed','z'),unit('job','failed','failed','a')])
  for (const column of ['name','state']) {
    for (const descending of [false,true]) {
      assert.deepEqual(sortServices(rows,{column,descending},serviceState),rows)
    }
  }
})

test('空快照、单行和零匹配在默认及两键双向排序下均可用',()=>{
  const one = [unit('worker')]
  const {counts,matches} = serviceList(one,'worker','failed')
  assert.equal(counts.running,1)
  assert.deepEqual(matches,[])
  for (const rows of [[],one,matches]) {
    assert.deepEqual(sortServices(rows,null,serviceState),rows)
    for (const column of ['name','state']) checkOrder(rows,column,rows,rows)
  }
})

test('名称或描述搜索叠加状态筛选，汇总取完整快照，五列 CSV 跟随当前行序',()=>{
  const a = unit('worker-2','failed','dead','Sync, retry')
  const b = unit('Sync-10','failed','failed')
  const rows = [a,unit('sync'),b,unit('other','failed','failed'),unit('off','inactive','dead')]
  const {counts,matches} = serviceList(rows,'  SYnc  ','failed')
  assert.deepEqual(matches,[a,b])
  const visible = sortServices(matches,nextServiceSort(null,'name'),serviceState)
  assert.deepEqual(visible,[b,a])
  assert.deepEqual(serviceSummary(counts),{all:5,running:1,failed:3,stopped:1,other:0,failedPercent:60})
  assert.equal(serviceCsv(visible),'单元名,加载状态,活动状态,子状态,描述\r\n'+
    'Sync-10.service,loaded,failed,failed,\r\nworker-2.service,loaded,failed,dead,"Sync, retry"\r\n')
  assert.equal(serviceCsv(sortServices(matches,null,serviceState)),serviceCsv([a,b]))
})

test('保留原始单元名和对象，排序不会改变日志入口支持范围',()=>{
  const supported = unit('Job@02')
  const escaped = unit('app\\x2dworker','failed','failed')
  const visible = sortServices([supported,escaped],nextServiceSort(null,'state'),serviceState)
  assert.equal(visible[0],escaped)
  assert.equal(visible[1],supported)
  assert.deepEqual(visible.map(row=>supportsJournal(row.name)),[false,true])
})

test('2,048 个服务完整排序，无遗漏或重复',()=>{
  const rows = Array.from({length:2048},(_,i)=>unit('job-'+(i+1)))
  checkOrder(rows,'name',rows,rows.toReversed())
  checkOrder(rows,'state',rows,rows)
})
