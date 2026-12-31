import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { selectedDistro } from '../src/wslDocker.ts'
import { sortWslContainers } from '../src/wslDockerSort.ts'

// Node 22 needs the extension for the WSL helpers resolved by Vite.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./wslDocker'?'./wslDocker.ts':id,ctx) }"
))
const {filterWslContainers,filterWslDistros} = await import('../src/wslDockerFilter.ts')
const {
  filterDistroState,filterDockerState,summarizeWslContainers,summarizeWslDistros,
} = await import('../src/wslDockerSummary.ts')

const distro = (name,state,version=2,isDefault=false)=>Object.freeze({name,state,version,isDefault})
const container = (id,state,fields={})=>Object.freeze({
  id:id.toString(16).padStart(64,'0'),name:'job-'+id,image:'demo.invalid/task:1',state,status:'',ports:'',...fields,
})
const distros = Object.freeze([
  distro('Dev 10','Installing'),distro('Legacy','已停止',1),
  distro('Dev 2','Running',2,true),distro('开发 环境','正在執行'),distro('dev 3','Not Running'),
])
const rows = Object.freeze([
  container(10,'paused',{status:'Up 1 hour (Paused)',ports:'[::1]:8080->80/tcp'}),
  container(8,'running',{status:'Up (unhealthy)'}),
  container(3,'exited',{status:'Exited (1) 2 hours ago'}),
  container(7,'dead',{status:'Up (healthy)'}),
  container(4,'created'),container(5,'removing'),container(6,'future',{image:'demo.invalid/special:2'}),
  container(2,'restarting',{status:'Restarting (1) 5 seconds ago'}),
])
const distroMatches = (query,state)=>filterDistroState(filterWslDistros(distros,query).matches,state)
const matches = (query,group,state)=>filterDockerState(filterWslContainers(rows,query,group).matches,state)

test('空快照所有档位为零，运行占比可显示，异常清单为空',()=>{
  const empty = Object.freeze([])
  const base = {total:0,runningPercent:0,issues:[]}
  assert.deepEqual(summarizeWslDistros(empty),{...base,counts:{running:0,stopped:0,unknown:0}})
  assert.deepEqual(summarizeWslContainers(empty),{...base,counts:{
    running:0,restarting:0,paused:0,created:0,exited:0,removing:0,dead:0,unknown:0,
  }})
  assert.deepEqual(filterDistroState(empty,'unknown'),[])
  assert.deepEqual(filterDockerState(empty,'issues'),[])
})

test('发行版复用完整英文、简繁中文状态，WSL 版本和默认标记不改变计数',()=>{
  const input = [' RUNNING ','正在运行','运行中','正在執行','執行中','Stopped',' 已停止 ','停止']
    .map((state,i)=>distro('Linux-'+i,state,i%2+1,i===7))
  assert.deepEqual(summarizeWslDistros(input),{
    total:8,counts:{running:5,stopped:3,unknown:0},runningPercent:63,issues:[],
  })
  assert.deepEqual(filterDistroState(input,'running'),input.slice(0,5))
  assert.deepEqual(filterDistroState(input,'stopped'),input.slice(5))
})

test('无法识别的发行版原文均进入异常清单，保留顺序和对象',()=>{
  const unknown = ['','\t','Not Running','Stopping','正在安装','constructor','__proto__']
    .map((state,i)=>distro('未知-'+i,state))
  const input = Object.freeze([distros[1],...unknown])
  const summary = summarizeWslDistros(input)
  assert.deepEqual(summary.counts,{running:0,stopped:1,unknown:7})
  assert.equal(summary.runningPercent,0)
  assert.deepEqual(summary.issues,unknown)
  summary.issues.forEach((row,i)=>assert.equal(row,unknown[i]))
  assert.deepEqual(filterDistroState(input,'unknown'),unknown)
})

test('发行版名称和状态取交集，零匹配也不切换右栏目标或缩小完整汇总',()=>{
  assert.deepEqual(distroMatches('  dEv ','unknown'),[distros[0],distros[4]])
  assert.deepEqual(distroMatches('发 环','running'),[distros[3]])
  assert.deepEqual(distroMatches('Installing','unknown'),[])
  assert.deepEqual(distroMatches('dev','stopped'),[])
  assert.equal(selectedDistro(distros,''),distros[2])
  assert.equal(selectedDistro(distros,'Legacy'),distros[1])
  assert.deepEqual(summarizeWslDistros(distros),{
    total:5,counts:{running:2,stopped:1,unknown:2},runningPercent:40,issues:[distros[0],distros[4]],
  })
  assert.equal(filterDistroState(distros,'all'),distros)
})

test('七种 Docker 状态与未知互斥，异常只看 state，健康说明和退出码不改变归类',()=>{
  assert.deepEqual(summarizeWslContainers(rows),{
    total:8,runningPercent:13,issues:[rows[0],rows[3],rows[6],rows[7]],
    counts:{running:1,restarting:1,paused:1,created:1,exited:1,removing:1,dead:1,unknown:1},
  })
  for (const row of rows) {
    const state = row.state==='future' ? 'unknown' : row.state
    assert.deepEqual(filterDockerState(rows,state),[row])
  }
  assert.equal(filterDockerState(rows,'all'),rows)
})

test('大小写、空白、原型键和筛选关键字不冒充已知 Docker 状态',()=>{
  const input = ['Running',' running ','EXITED','',' ','__proto__','constructor','toString','issues','all','unknown']
    .map((state,i)=>container(i,state,{status:'Up (healthy)'}))
  const {counts,runningPercent,issues} = summarizeWslContainers(input)
  assert.equal(counts.unknown,input.length)
  assert.equal(Object.values(counts).reduce((a,b)=>a+b),input.length)
  assert.equal(runningPercent,0)
  assert.deepEqual(issues,input)
  const grouped = filterWslContainers(input,'','other')
  assert.equal(grouped.counts.other,input.length)
  assert.deepEqual(filterDockerState(grouped.matches,'unknown'),input)
  assert.deepEqual(filterDockerState(grouped.matches,'issues'),input)
})

test('占比按完整行数四舍五入，覆盖单行、循环小数、半档及接近两端的值',()=>{
  for (const [running,total,expected] of [[0,1,0],[1,1,100],[1,3,33],[2,3,67],[1,8,13],[1,256,0],[255,256,100]]) {
    const input = Array.from({length:total},(_,i)=>i<running?'running':'other')
    const a = summarizeWslDistros(input.map((state,i)=>distro('dev-'+i,state)))
    const b = summarizeWslContainers(input.map((state,i)=>container(i,state)))
    for (const summary of [a,b]) {
      assert.equal(summary.runningPercent,expected)
      assert.equal(summary.counts.running,running)
      assert.equal(summary.issues.length,total-running)
    }
  }
})

test('端口、说明、镜像、状态原文、中文状态、完整 ID 搜索与分组和异常取交集',()=>{
  for (const [query,index] of [['8080',0],[' (PAUSED) ',0],['/SPECIAL:',6],['future',6],['重启中',7],[rows[3].id,3]]) {
    assert.deepEqual(matches(query,'other','issues'),[rows[index]])
  }
  assert.deepEqual(matches('unhealthy','running','running'),[rows[1]])
  assert.deepEqual(matches('job-10demo.invalid','other','issues'),[])
  assert.deepEqual(matches('.*','other','issues'),[])
})

test('互斥条件和无匹配关键词只清空结果，原按钮与细分计数均来自完整快照',()=>{
  const summary = summarizeWslContainers(rows)
  for (const [query,group,state] of [['','running','issues'],['','other','exited'],['','stopped','paused'],
    ['job-7','other','restarting'],['absent','all','all']]) {
    const filtered = filterWslContainers(rows,query,group)
    assert.deepEqual(filterDockerState(filtered.matches,state),[])
    assert.deepEqual(filtered.counts,{all:8,running:1,stopped:1,other:6})
    assert.deepEqual(summarizeWslContainers(rows),summary)
  }
  assert.deepEqual(matches('','stopped','exited'),[rows[2]])
  assert.deepEqual(matches('','all','issues'),[rows[7],rows[6],rows[3],rows[0]])
})

test('同名容器依完整 ID 区分，筛选和排序后日志目标仍是原行',()=>{
  const a = container(1,'paused',{name:'same'})
  const b = container(2,'paused',{name:'same'})
  const input = Object.freeze([b,container(3,'created',{name:'same'}),a])
  const summary = summarizeWslContainers(input)
  assert.deepEqual(summary.issues,[b,a])
  const filtered = filterDockerState(filterWslContainers(input,'same','other').matches,'issues')
  for (const column of ['name','image','state']) for (const descending of [false,true]) {
    const result = sortWslContainers(filtered,{column,descending})
    assert.equal(result.length,2)
    assert.equal(result[0],a)
    assert.equal(result[1],b)
    assert.equal(result[1].id.length,64)
  }
})

test('四个分组与十种汇总选择、关键词及七种顺序交叉核对',()=>{
  const expected = {
    all:rows,issues:[rows[0],rows[3],rows[6],rows[7]],running:[rows[1]],exited:[rows[2]],
    paused:[rows[0]],dead:[rows[3]],created:[rows[4]],removing:[rows[5]],unknown:[rows[6]],restarting:[rows[7]],
  }
  const sorts = [null,...['name','image','state'].flatMap(column=>[false,true].map(descending=>({column,descending})))]
  for (const group of ['all','other','running','stopped']) for (const query of ['','job-1','UP','不存在']) {
    const base = Object.freeze(filterWslContainers(rows,query,group).matches)
    for (const [selection,subset] of Object.entries(expected)) {
      const narrowed = Object.freeze(filterDockerState(base,selection))
      for (const sort of sorts) {
        const reference = sortWslContainers(base,sort).filter(row=>subset.includes(row))
        assert.deepEqual(sortWslContainers(narrowed,sort),reference)
      }
    }
  }
})

test('刷新后状态消失、清空、重现，同一 ID 的旧异常不计入新快照',()=>{
  const before = Object.freeze([container(1,'dead')])
  const after = Object.freeze([container(1,'running')])
  for (const [input,count] of [[before,1],[after,0],[[],0],[before,1]]) {
    const summary = summarizeWslContainers(input)
    assert.equal(summary.counts.dead,count)
    assert.equal(summary.issues.length,count)
    assert.equal(filterDockerState(input,'dead').length,count)
    assert.equal(filterDockerState(input,'issues').length,count)
  }
})

test('256 个发行版在名称上限和混合状态下完整计数，隐藏默认项不影响选择',()=>{
  const input = Object.freeze(Array.from({length:256},(_,i)=>
    distro(('环境'+i).padEnd(128,'x'),['运行中','已停止','切换中','Running'][i%4],i%2+1,i===255)))
  const summary = summarizeWslDistros(input)
  assert.deepEqual(summary.counts,{running:128,stopped:64,unknown:64})
  assert.equal(summary.runningPercent,50)
  assert.deepEqual(summary.issues,input.filter((_,i)=>i%4===2))
  assert.deepEqual(filterDistroState(filterWslDistros(input,'环境2').matches,'unknown'),
    summary.issues.filter(row=>row.name.startsWith('环境2')))
  assert.equal(selectedDistro(input,''),input[255])
})

test('2,048 个冻结容器完整汇总并筛出 1,024 个异常，重排子集不改变清单',()=>{
  const input = Object.freeze(Array.from({length:2048},(_,i)=>container(i,rows[i%8].state)))
  const summary = summarizeWslContainers(input)
  assert.equal(summary.total,2048)
  assert.equal(summary.runningPercent,13)
  assert.deepEqual(Object.values(summary.counts),Array(8).fill(256))
  assert.equal(summary.issues.length,1024)
  const filtered = filterWslContainers(input,'JOB-','other')
  assert.deepEqual(filtered.counts,{all:2048,running:256,stopped:256,other:1536})
  const result = sortWslContainers(filterDockerState(filtered.matches,'issues'),{column:'name',descending:true})
  const expected = input.filter((_,i)=>[0,3,6,7].includes(i%8))
  assert.deepEqual(result,expected.toReversed())
  assert.deepEqual(summary.issues,expected)
})
