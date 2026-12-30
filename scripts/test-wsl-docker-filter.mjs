import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'

// Node 22 needs the extension that Vite resolves for the existing WSL matcher.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./wslDocker'?'./wslDocker.ts':id,ctx) }"
))
const {filterWslContainers,filterWslDistros} = await import('../src/wslDockerFilter.ts')

const container = (id,name,state,image,status=state,ports='')=>Object.freeze({
  id:id.toString(16).padStart(64,'0'),name,state,image,status,ports,
})
const api = container(1,'api-2','running','demo.invalid/web:2','Up (unhealthy)','127.0.0.1:8080->80/tcp')
const worker = container(2,'API-10','running','demo.invalid/job:2')
const build = container(3,'build','exited','demo.invalid/API:1','Exited (0)')
const cache = container(4,'cache','paused','demo.invalid/web:2','Up (Paused)')
const rows = Object.freeze([cache,worker,build,api])
const counts = {all:4,running:2,stopped:1,other:1}

test('全部保留 WSL 运行中优先、名称自然排序和完整 ID 收尾，不修改快照',()=>{
  const another = container(5,'API-2','running','demo.invalid/web:2')
  const input = Object.freeze([another,...rows])
  const {matches} = filterWslContainers(input,'  ','all')
  assert.deepEqual(matches,[api,another,worker,build,cache])
  assert.equal(matches[0],api)
  assert.deepEqual(input,[another,cache,worker,build,api])
})

test('运行中和已停止只看机器状态，健康和暂停说明不影响归类',()=>{
  assert.deepEqual(filterWslContainers(rows,'','running'),{counts,matches:[api,worker]})
  assert.deepEqual(filterWslContainers(rows,'','stopped'),{counts,matches:[build]})
  assert.deepEqual(filterWslContainers(rows,'','other'),{counts,matches:[cache]})
})

test('创建、暂停、重启、移除、失效及未知状态都计入其他',()=>{
  const states = ['created','paused','restarting','removing','dead','waiting','constructor','']
  const others = states.map((state,i)=>container(i+10,'task-'+i,state,'demo.invalid/job','Up'))
  assert.deepEqual(filterWslContainers([api,build,...others],'','other'),{
    counts:{all:10,running:1,stopped:1,other:8},matches:others,
  })
})

test('名称或镜像独立匹配连续子串，忽略大小写和首尾空白',()=>{
  assert.deepEqual(filterWslContainers(rows,'  aPi\t','all'),{counts,matches:[api,worker,build]})
  assert.deepEqual(filterWslContainers(rows,'/WEB:2','all'),{counts,matches:[api,cache]})
  assert.deepEqual(filterWslContainers(rows,'api-2demo.invalid','all').matches,[])
  assert.deepEqual(filterWslContainers(rows,'.*','all').matches,[])
})

test('状态与关键词取交集，切换和清空条件均不改变全量计数',()=>{
  assert.deepEqual(filterWslContainers(rows,'api','running'),{counts,matches:[api,worker]})
  assert.deepEqual(filterWslContainers(rows,'api','stopped'),{counts,matches:[build]})
  assert.deepEqual(filterWslContainers(rows,'web:2','other'),{counts,matches:[cache]})
  assert.deepEqual(filterWslContainers(rows,'','all'),{counts,matches:[api,worker,build,cache]})
})

test('保留原演示的端口、完整 ID 片段、状态和说明搜索',()=>{
  assert.deepEqual(filterWslContainers(rows,'8080','running').matches,[api])
  assert.deepEqual(filterWslContainers(rows,build.id.slice(-16),'stopped').matches,[build])
  assert.deepEqual(filterWslContainers(rows,'已暂停','other').matches,[cache])
  assert.deepEqual(filterWslContainers(rows,'unhealthy','running').matches,[api])
  assert.deepEqual(filterWslContainers(rows,'8080','other').matches,[])
})

test('容器空快照与关键词或交集零匹配可区分',()=>{
  assert.deepEqual(filterWslContainers([],'api','running'),{
    counts:{all:0,running:0,stopped:0,other:0},matches:[],
  })
  assert.deepEqual(filterWslContainers(rows,'missing','all'),{counts,matches:[]})
  assert.deepEqual(filterWslContainers(rows,'api','other'),{counts,matches:[]})
  assert.deepEqual(filterWslContainers([api],'','stopped'),{
    counts:{all:1,running:1,stopped:0,other:0},matches:[],
  })
})

const distros = Object.freeze([
  {name:'Ubuntu-24.04',state:'Running',version:2,isDefault:true},
  {name:'开发 环境',state:'正在运行',version:2,isDefault:false},
  {name:'Ubuntu-22.04',state:'Stopped',version:1,isDefault:false},
].map(Object.freeze))

test('发行版仅匹配名称，支持中文、内部空格、大小写和首尾空白，保留原序与总数',()=>{
  assert.deepEqual(filterWslDistros(distros,'  UBUNTU- '),{total:3,matches:[distros[0],distros[2]]})
  assert.deepEqual(filterWslDistros(distros,' 发 环 '),{total:3,matches:[distros[1]]})
  assert.deepEqual(filterWslDistros(distros,'\t '),{total:3,matches:distros})
  for (const q of ['running','正在运行','默认','.*','开发环境']) {
    assert.deepEqual(filterWslDistros(distros,q),{total:3,matches:[]})
  }
})

test('无发行版与筛选后零匹配可区分',()=>{
  assert.deepEqual(filterWslDistros([],'Debian'),{total:0,matches:[]})
  assert.deepEqual(filterWslDistros(distros,'Debian'),{total:3,matches:[]})
})
