import assert from 'node:assert/strict'
import test from 'node:test'
import {
  allContainerFilters, containerHealth, containerHealthCounts, containerHealthFilters, filterContainerHealth,
} from '../src/containerHealth.ts'
import {containerList} from '../src/containerList.ts'
import {nextSort, sortContainers} from '../src/containerSort.ts'
import {containerCsv, containerSummary} from '../src/containerExport.ts'

test('健康和不健康只匹配完整标记，unhealthy 不会命中 healthy',()=>{
  for (const status of ['Up (healthy)','Up 2 days (healthy)','  UP   About a minute  ( HEALTHY )  '])
    assert.equal(containerHealth(status),'healthy',status)
  for (const status of ['Up (unhealthy)','Up 10 seconds (UNHEALTHY)','Up 1 day (health: unhealthy)'])
    assert.equal(containerHealth(status),'unhealthy',status)
})

test('启动中的健康检查兼容冒号两侧空白和大小写，与容器重启分开',()=>{
  for (const status of ['Up (health: starting)','Up 1 second (health:starting)',
    'Up Less than a second ( Health  :  STARTING )','Up (starting)'])
    assert.equal(containerHealth(status),'starting',status)
  assert.equal(containerHealth('Restarting (1) 8 seconds ago'),'none')
})

test('常规状态无健康标记时归入无健康检查，暂停标记和退出码不表示健康结果',()=>{
  for (const status of ['Up','Up 5 hours','Up About an hour','Up 1 day (Paused)','Created',
    'Exited','Exited (0) 4 hours ago','Exited (137) About a minute ago','Dead','Removal In Progress'])
    assert.equal(containerHealth(status),'none',status)
})

test('空白、未知格式、残缺或矛盾的标记均归入未知',()=>{
  for (const status of ['','   ','unknown','healthy','startup (healthy)','Exited (healthy)',
    'Up 1 hour unhealthy','Up 3 seconds health: starting','Up unhealthy (healthy)',
    'Up ()','Up (health: )','Up (health: pending)','Up (not healthy)','Up (unhealthy-ish)',
    'Up (healthy','Up 1 hour (healthy) (unhealthy)','Up (healthy) extra','Up (health: starting soon)'])
    assert.equal(containerHealth(status),'unknown',status)
})

function row(id,name,status,state='running',image='demo.invalid/fleet:2') {
  const group = state==='running' ? 'running' : state==='exited' ? 'stopped' : 'other'
  return Object.freeze({
    id:id.toString(16).padStart(12,'0'),name,image,status,state,group,
    createdAt:'2026-12-28 10:00:00 +0000 UTC',ports:'',
  })
}
const rows = Object.freeze([
  row(2,'worker-2','Up 1 hour (healthy)'),
  row(3,'rollback','Exited (0) 5 hours ago','exited'),
  row(4,'standby','Up 1 hour (Paused)','paused'),
  row(5,'warning','Up 2 days (unhealthy)'),
  row(6,'boot','Up (health: starting)'),
  row(7,'invalid','Up (health: pending)'),
  row(8,'cache','Up 1 hour','running','demo.invalid/cache:1'),
  row(0xabcd,'Worker-10','Up 1 day (healthy)','running','demo.invalid/fleet:10'),
])
const totals = {all:8,healthy:2,unhealthy:1,starting:1,none:3,unknown:1}
const groups = {all:8,running:6,stopped:1,other:1}
const header = '短 ID,名称,镜像,状态,状态说明,创建时间,端口摘要\r\n'

function view(filters,sort=null,snapshot=rows) {
  const {query,group,health} = {...allContainerFilters,...filters}
  const {counts,matches} = containerList(snapshot,query,group)
  return {counts,healthCounts:containerHealthCounts(snapshot),
    matches:sortContainers(filterContainerHealth(matches,health),sort)}
}

test('每行只计入一个档位，全部档位沿用既有默认顺序及原始对象',()=>{
  const ordered = Object.freeze(containerList(rows,'','all').matches)
  assert.deepEqual(Object.keys(containerHealthFilters),Object.keys(totals))
  assert.deepEqual(containerHealthCounts(rows),totals)
  assert.equal(filterContainerHealth(ordered,'all'),ordered)
  const expected = {healthy:[7,0],unhealthy:[3],starting:[4],none:[6,1,2],unknown:[5]}
  for (const [health,indices] of Object.entries(expected)) {
    const matches = filterContainerHealth(ordered,health)
    assert.equal(matches.length,totals[health])
    indices.forEach((index,i)=>assert.equal(matches[i],rows[index]))
  }
})

test('健康、运行分组及关键词取交集，名称、镜像、短 ID 忽略大小写和首尾空白',()=>{
  for (const [query,group,health,indices] of [
    ['  fLEet:  ','all','none',[1,2]],['fleet:','stopped','none',[1]],
    ['fleet:','other','none',[2]],['fleet:','running','none',[]],
    ['  WoRKEr-2 ','running','healthy',[0]],[' AbCd ','all','healthy',[7]],
    ['fleet:','running','unhealthy',[3]],['','stopped','starting',[]],
    ['healthy','all','healthy',[]],['starting','all','starting',[]],
  ]) {
    const result = view({query,group,health})
    assert.deepEqual(result.matches,indices.map(i=>rows[i]))
    assert.deepEqual(result.counts,groups)
    assert.deepEqual(result.healthCounts,totals)
  }
})

test('健康异常仍计入运行中，零匹配时各组占比仍来自完整快照',()=>{
  const {counts,matches} = view({health:'unhealthy',group:'stopped'})
  assert.deepEqual(matches,[])
  assert.deepEqual(containerSummary(counts),{
    all:{count:8,percent:100},running:{count:6,percent:75},
    stopped:{count:1,percent:13},other:{count:1,percent:13},
  })
})

test('健康取 status 原文，状态排序取 state，筛选分组取 group',()=>{
  const changed = Object.freeze([...rows,{...rows[2],id:'0000000000ff',status:'Up (unhealthy)'}])
  const filters = {health:'unhealthy'}
  const asc = nextSort(null,'state')
  assert.deepEqual(view(filters,asc,changed).matches,[rows[3],changed.at(-1)])
  assert.deepEqual(view(filters,nextSort(asc,'state'),changed).matches,[changed.at(-1),rows[3]])
  assert.deepEqual(view({...filters,group:'other'},null,changed).matches,[changed.at(-1)])
})

test('名称和镜像自然序可反转，七列 CSV 只含交集行并保留原始状态说明',()=>{
  const filters = {query:'fleet:',group:'running',health:'healthy'}
  assert.deepEqual(view(filters).matches,[rows[7],rows[0]])
  for (const column of ['name','image']) {
    const asc = nextSort(null,column)
    for (const [sort,expected] of [[asc,[rows[0],rows[7]]],[nextSort(asc,column),[rows[7],rows[0]]]]) {
      const {matches} = view(filters,sort)
      assert.deepEqual(matches,expected)
      assert.equal(containerCsv(matches),header+expected.map(r=>
        [r.id,r.name,r.image,r.state,r.status,r.createdAt,r.ports].join(',')+'\r\n').join(''))
    }
  }
})

test('名称和镜像中的健康词只影响关键词匹配，未知说明沿用 CSV 转义和公式防护',()=>{
  const item = row(11,'healthy-worker','=pending, "healthy"','running','demo.invalid/unhealthy:3')
  const snapshot = [item]
  const {matches} = view({query:'UNHEALTHY',health:'unknown'},null,snapshot)
  assert.equal(matches[0],item)
  assert.deepEqual(view({health:'healthy'},null,snapshot).matches,[])
  assert.deepEqual(view({health:'unhealthy'},null,snapshot).matches,[])
  assert.equal(containerCsv(matches),header+
    `00000000000b,healthy-worker,demo.invalid/unhealthy:3,running,"'=pending, ""healthy""",2026-12-28 10:00:00 +0000 UTC,\r\n`)
})

test('空快照的全部计数为零，任意健康档位均无匹配行',()=>{
  for (const health of Object.keys(containerHealthFilters)) {
    const result = view({query:'x',group:'other',health},nextSort(null,'state'),[])
    assert.deepEqual(result.counts,{all:0,running:0,stopped:0,other:0})
    assert.deepEqual(result.healthCounts,{all:0,healthy:0,unhealthy:0,starting:0,none:0,unknown:0})
    assert.deepEqual(result.matches,[])
    assert.equal(containerCsv(result.matches),header)
  }
})

test('零匹配时切回健康不限保留其他条件，清除全部筛选保留排序',()=>{
  const sort = nextSort(null,'name')
  const active = {query:'fleet:',group:'stopped',health:'healthy'}
  assert.deepEqual(view(active,sort).matches,[])
  assert.deepEqual(view({...active,health:'all'},sort).matches,[rows[1]])
  assert.deepEqual(allContainerFilters,{query:'',group:'all',health:'all'})
  assert.deepEqual(view(allContainerFilters,sort).matches.map(r=>r.name),
    ['boot','cache','invalid','rollback','standby','warning','worker-2','Worker-10'])
})

test('同一短 ID 刷新后由启动中转为健康，旧快照计数不变',()=>{
  const first = view({health:'starting'})
  const fresh = rows.with(4,Object.freeze({...rows[4],status:'Up 1 minute (healthy)'}))
  const second = view({health:'starting'},null,fresh)
  assert.deepEqual(second.matches,[])
  assert.deepEqual(second.healthCounts,{...totals,healthy:3,starting:0})
  assert.deepEqual(second.counts,groups)
  assert.deepEqual(first.healthCounts,totals)
  assert.deepEqual(first.matches,[rows[4]])
})

test('2,048 行上限按整份快照计数，四位数的匹配结果完整导出',()=>{
  const many = Object.freeze(Array.from({length:2048},(_,i)=>
    row(i,'unit-'+i,i%2?'Up 2 hours':'Up 2 hours (unhealthy)')))
  const {healthCounts,matches} = view({health:'none',group:'running',query:'unit-'},nextSort(null,'name'),many)
  assert.deepEqual(healthCounts,{all:2048,healthy:0,unhealthy:1024,starting:0,none:1024,unknown:0})
  assert.equal(matches.length,1024)
  assert.deepEqual(matches,many.filter((_,i)=>i%2))
  assert.deepEqual(containerCsv(matches).split('\r\n').slice(1,-1).map(line=>line.split(',')[0]),matches.map(r=>r.id))
})
