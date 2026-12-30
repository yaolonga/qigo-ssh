import assert from 'node:assert/strict'
import test from 'node:test'
import {
  containerState, distroState, logText, matchingContainers, selectedDistro,
} from '../src/wslDocker.ts'

const distros = Object.freeze([
  {name:'开发 环境',state:'正在运行',version:2,isDefault:false},
  {name:'Debian',state:'Stopped',version:1,isDefault:true},
].map(Object.freeze))

test('首次选默认发行版，刷新保留仍存在的精确选择',()=>{
  assert.equal(selectedDistro(distros,''),distros[1])
  assert.equal(selectedDistro(distros,'开发 环境'),distros[0])
  assert.equal(selectedDistro(distros,'开发'),distros[1])
})

test('发行版消失时回退到默认、首项或空结果',()=>{
  assert.equal(selectedDistro(distros,'removed'),distros[1])
  assert.equal(selectedDistro(distros.slice(0,1),'removed'),distros[0])
  assert.equal(selectedDistro([],''),undefined)
})

test('中英文 WSL 运行状态匹配完整字段，未识别的状态不自动启动',()=>{
  for (const state of ['running',' Running ','RUNNING','正在运行','运行中','正在執行','執行中']) {
    assert.equal(distroState(state),'running')
  }
  for (const state of ['Stopped',' 已停止','停止']) assert.equal(distroState(state),'stopped')
  for (const state of ['','Not Running','Stopping','未运行','Running 2','Installing','已暂停']) {
    assert.equal(distroState(state),'unknown')
  }
})

test('Docker 按机器状态分类，不根据 Up 或健康说明推断，未识别值按原文显示',()=>{
  const states = ['running','paused','restarting','exited','created','removing','dead','waiting','constructor']
  assert.deepEqual(states.map(containerState),[
    '运行中','已暂停','重启中','已退出','已创建','移除中','已失效','waiting','constructor',
  ])
})

const app = (n,name,state,details={})=>Object.freeze({
  id:n.toString(16).padStart(64,'0'),name,state,image:'demo.invalid/service:1',status:state,ports:'',...details,
})
const worker = app(9,'worker-2','running',{
  ports:'127.0.0.1:8080->80/tcp, [::1]:443->443/tcp',status:'Up 1 hour (healthy)',
})
const paused = app(12,'cache','paused',{image:'demo.invalid/Cache:7',status:'Up 2 days (Paused)'})
const batch = app(27,'Worker-10','running')
const stopped = app(19,'build','exited',{status:'Exited (1) 2 minutes ago'})
const rows = Object.freeze([paused,batch,worker,stopped])

test('运行中优先，再按名称自然排序且不改变输入',()=>{
  const expected = [worker,batch,stopped,paused]
  assert.deepEqual(matchingContainers(rows,''),expected)
  assert.deepEqual(matchingContainers(rows.toReversed(),'  '),expected)
  assert.deepEqual(rows,[paused,batch,worker,stopped])
})

test('名称相同时以完整容器 ID 升序稳定收尾',()=>{
  const other = app(2,'WORKER-2','running')
  assert.deepEqual(matchingContainers([worker,other],''),[other,worker])
  assert.deepEqual(matchingContainers([other,worker],''),[other,worker])
})

test('名称、镜像、完整 ID 中的片段、IPv6 与端口映射均可搜索',()=>{
  assert.deepEqual(matchingContainers(rows,'  WORKER-  '),[worker,batch])
  assert.deepEqual(matchingContainers(rows,'cache:7'),[paused])
  assert.deepEqual(matchingContainers(rows,'0001B'),[batch])
  assert.deepEqual(matchingContainers(rows,'[::1]'),[worker])
  assert.deepEqual(matchingContainers(rows,'8080->80/tcp'),[worker])
})

test('可按机器状态、中文显示名或状态说明筛选',()=>{
  assert.deepEqual(matchingContainers(rows,'RUNNING'),[worker,batch])
  assert.deepEqual(matchingContainers(rows,'已暂停'),[paused])
  assert.deepEqual(matchingContainers(rows,'(Healthy)'),[worker])
  assert.deepEqual(matchingContainers(rows,'Exited (1)'),[stopped])
})

test('零容器、无匹配和跨字段文本不会误匹配',()=>{
  assert.deepEqual(matchingContainers([],''),[])
  assert.deepEqual(matchingContainers(rows,'.*'),[])
  assert.deepEqual(matchingContainers(rows,'builddemo.invalid'),[])
})

test('日志保留中文、空行、制表符和普通文本，统一换行并清除颜色序列',()=>{
  assert.equal(logText(''),'')
  assert.equal(logText('开始\r\n\t\x1b[1;32mready\x1b[0m\r\n\r结束'),'开始\n\tready\n\n结束')
  assert.equal(logText('<b>demo</b>'),'<b>demo</b>')
})

test('日志中的 NUL、转义和双向控制符不能改变后续文字方向',()=>{
  assert.equal(logText('a\x00b\x1b[2J\u202e123\u2069\x7f'),'a�b�[2J�123��')
  assert.equal(logText('x'.repeat(512*1024)).length,512*1024)
})
