import test from 'node:test'
import assert from 'node:assert/strict'
import {defaultSort,formatRss,nextSort,processList,processState} from '../src/processList.ts'

const base = {ppid:567,user:'Example',cpu:1.1,memory:3.2,rssKib:3100,stat:'Ss',elapsed:'47:59'}
const rows = [
  {...base,pid:12,name:'demo  worker',cpu:135.6},
  {...base,pid:3,name:'Demo.Queue',user:'Model',rssKib:3140},
  {...base,pid:20,name:'资源同步',user:'示例',memory:12.3,rssKib:12300},
  {...base,pid:100,name:'exec',cpu:9.1,memory:1.2,rssKib:1200},
]
const ids=(query='',sort=defaultSort)=>processList(rows,query,sort).map(r=>r.pid)

test('进程搜索按名称、用户或 PID 连续匹配，忽略首尾空白和大小写',()=>{
  for (const [query,pids] of [
    ['  dEMo ',[12,3]],['DEMo.Q',[3]],['demo  worker',[12]],['示例',[20]],['资',[20]],
    ['EXAMPLE',[12,100]],['2',[12,20]],['100',[100]],['  ',[12,100,3,20]],
  ]) assert.deepEqual(ids(query),pids,query)
})

test('父 PID、状态、时长与百分比不参与匹配，特殊字符按字面处理',()=>{
  for (const q of ['567','Ss','47:59','135.6','.*','[']) assert.deepEqual(ids(q),[],q)
  assert.deepEqual(processList([], '', defaultSort),[])
})

test('默认按 CPU 数值降序，允许超过 100%，同值按 PID 升序且不改变快照',()=>{
  const copy=structuredClone(rows)
  assert.deepEqual(ids(),[12,100,3,20])
  assert.deepEqual(ids('',nextSort(defaultSort,'cpu')),[3,20,100,12])
  assert.deepEqual(rows,copy)
})

test('内存降序，同百分比比较 RSS，切换 PID 按数值升序，重复选择反转',()=>{
  const mem=nextSort(defaultSort,'memory'), pid=nextSort(mem,'pid')
  assert.deepEqual(ids('',mem),[20,3,12,100])
  assert.deepEqual(ids('demo',mem),[3,12])
  assert.deepEqual(ids('',nextSort(mem,'memory')),[100,12,3,20])
  assert.deepEqual(ids('',pid),[3,12,20,100])
  assert.deepEqual(ids('',nextSort(pid,'pid')),[100,20,12,3])
  assert.deepEqual(nextSort(pid,'cpu'),defaultSort)
})

test('RSS 使用二进制 MiB，零值与非零小值可区分',()=>{
  for (const [kib,text] of [[0,'0 MiB'],[1,'<0.1 MiB'],[102,'<0.1 MiB'],[103,'0.1 MiB'],
    [1024,'1.0 MiB'],[1536,'1.5 MiB'],[1572864,'1536.0 MiB']]) assert.equal(formatRss(kib),text)
})

test('状态文案取 STAT 首字符，区分暂停与跟踪暂停，保留未知提示',()=>{
  for (const [stat,label] of [['Rl+','运行或就绪'],['S<s','睡眠'],['D','不可中断睡眠'],
    ['I','空闲'],['Z','僵尸'],['T','已暂停'],['t','跟踪暂停'],['X','已终止'],['?','未知状态'],['','未知状态']])
    assert.equal(processState(stat),label)
})
