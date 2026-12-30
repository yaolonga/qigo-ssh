import assert from 'node:assert/strict'
import {register} from 'node:module'
import test from 'node:test'
import {containerCsv, containerSummary} from '../src/containerExport.ts'
import {containerHealthCounts, containerHealthFilters} from '../src/containerHealth.ts'
import {containerFilters, containerList} from '../src/containerList.ts'
import {containerColumns, nextSort, sortContainers} from '../src/containerSort.ts'

// Node's type stripping needs extensions on Vite's two runtime imports.
register('data:text/javascript,'+encodeURIComponent(`
  export function resolve(id,ctx,next) {
    return next(['./containerHealth','./containerList'].includes(id) ? id+'.ts' : id,ctx)
  }
`))
const {
  allSummaryFilters, filterSummaryContainers, hasPortMapping, healthOptionKey, imageRepository, summarizeContainers,
} = await import('../src/containerSummary.ts')

const repo = 'registry.invalid:5000/demo/api'
const cache = 'demo.invalid/cache'
const published = '127.0.0.1:8080->80/tcp, [::1]:8443->443/tcp'
const header = '短 ID,名称,镜像,状态,状态说明,创建时间,端口摘要\r\n'
const createdAt = '2026-12-28 10:00:00 +0000 UTC'
function row(id,fields={}) {
  return Object.freeze({
    id:id.toString(16).padStart(12,'0'),name:'worker-'+id,image:repo+':2',group:'running',
    state:'running',status:'Up 1 hour (healthy)',createdAt,ports:'',...fields,
  })
}
const rows = Object.freeze([
  row(2,{ports:published}),
  row(0xabcd,{name:'Worker-10',image:repo+':10@sha256:abc',ports:'8080->80/tcp'}),
  row(3,{status:'Up (unhealthy)',ports:'6379/tcp'}),
  row(4,{status:'Up (health: starting)',image:repo}),
  row(5,{status:'Up (health: pending)',image:cache+':1',ports:'53/udp, :::9053->53/udp'}),
  row(6,{state:'exited',group:'stopped',status:'Exited (0) 5 hours ago'}),
  row(7,{state:'paused',group:'other',status:'Up (Paused)',image:cache+':2'}),
  row(8,{state:'restarting',group:'other',status:'Restarting (1) 1 second ago'}),
  row(9,{status:'Up 1 hour',image:repo+'@sha256:1234'}),
])
const counts = {all:9,running:6,stopped:1,other:2}
const empty = {all:0,healthy:0,unhealthy:0,starting:0,none:0,unknown:0}
const full = summarizeContainers(rows)
function view(filters={},sort=null,summary=full) {
  const result = filterSummaryContainers(summary,{...allSummaryFilters,...filters})
  return sortContainers(Object.freeze(result.matches),sort)
}

test('标签只从最后一段去除，保留仓库端口、IPv6、层级和大小写',()=>{
  for (const name of ['alpine','org/alpine',repo,'Registry.invalid/Org/API','[2001:db8::1]:443/team/image']) {
    for (const suffix of ['',':latest',':2026.12-rc_2','@sha256:deadbeef',':v1@sha512:abcd']) {
      assert.equal(imageRepository('  '+name+suffix+'  '),name,name+suffix)
    }
  }
  assert.equal(imageRepository('demo:5000'),'demo')
  assert.equal(imageRepository('demo:5000/web'),'demo:5000/web')
})

test('空白、非文本、悬空镜像、裸 ID 和残缺引用归未知仓库',()=>{
  for (const image of [null,undefined,0,false,{},['demo'],Symbol(),'','  ','<none>','<none>:<none>',
    'sha256:deadbeef','a'.repeat(12),'f'.repeat(64),'@sha256:ab',':tag','app:','app@','x@y@z','app:1:2',
    'reg/', 'reg/:v1','/demo','reg//app','bad name','bad\0name','bad\u202ename']) {
    assert.equal(imageRepository(image),'')
  }
})

test('仓库按容器数降序，同数按完整仓库名升序，特殊键与不限、未知互不混淆',()=>{
  const images = ['constructor:2','__proto__:v1','all:3','ALL','constructor','all@sha256:ab','<none>',null]
  const summary = summarizeContainers(images.map((image,i)=>row(i,{image})))
  assert.deepEqual([...summary.repositories],[['',2],['all',2],['constructor',2],['ALL',1],['__proto__',1]])
  for (const [repository,count] of summary.repositories) {
    assert.equal(view({repository},null,summary).length,count)
  }
  assert.deepEqual(view({repository:''},null,summary).map(r=>r.image),['<none>',''])
  assert.equal(view({},null,summary).length,images.length)
})

test('映射识别 IPv4、IPv6、无地址、端口范围、混合暴露及三个协议',()=>{
  for (const ports of [published,'0.0.0.0:1->65535/tcp',':::9053->53/udp','[::]:65535->1/sctp',
    ' 8080 -> 80 ','80/tcp, [2001:db8::2]:8000-8002->80-82/TCP, 99/udp','bad, 3000->30/tcp']) {
    assert.equal(hasPortMapping(ports),true,ports)
  }
})

test('暴露端口、异常字段、残缺箭头、非法端口和逆序范围均不算映射',()=>{
  for (const ports of [undefined,null,Symbol(),{},['1->1'],42,'','  ','6379/tcp','80/tcp, 8000-8002/udp',
    '127.0.0.1:9080','->','->80/tcp','8080->','a->b','8080->80/bad','0->80','1->65536','65536->1',
    '9-8->1-2/tcp','1-2->2-1/udp','1->1-99999','1->1/tcp extra','1->1->2']) {
    assert.equal(hasPortMapping(ports),false)
  }
})

test('完整快照按容器计数，多个端点只计一次，暴露和空端口都可选无映射',()=>{
  assert.deepEqual([...full.repositories],[[repo,7],[cache,2]])
  assert.deepEqual(full.mappings,{all:9,mapped:3,unmapped:6})
  const mapped = view({mapping:'mapped'})
  const unmapped = view({mapping:'unmapped'})
  assert.deepEqual(mapped,[rows[1],rows[0],rows[4]])
  assert.ok(unmapped.includes(rows[2]) && unmapped.includes(rows[3]))
  assert.equal(new Set([...mapped,...unmapped]).size,rows.length)
  assert.equal(mapped.length+unmapped.length,rows.length)
})

test('三组 × 五档含零值，行列合计与原健康、运行计数及各格匹配数相符',()=>{
  assert.deepEqual(full.groups,{
    all:{all:9,healthy:2,unhealthy:1,starting:1,none:4,unknown:1},
    running:{all:6,healthy:2,unhealthy:1,starting:1,none:1,unknown:1},
    stopped:{...empty,all:1,none:1},other:{...empty,all:2,none:2},
  })
  assert.deepEqual(full.groups.all,containerHealthCounts(rows))
  for (const [group,bucket] of Object.entries(full.groups)) {
    assert.equal(bucket.all,counts[group])
    for (const [health,count] of Object.entries(bucket)) assert.equal(view({group,health}).length,count)
  }
})

test('七种原始状态与五档健康独立组合，原状态不会被退出码和健康词覆盖',()=>{
  const statuses = {healthy:'UP (HEALTHY)',unhealthy:'Up (unhealthy)',starting:'Up (starting)',
    none:'Created',unknown:'Up (healthy) (unhealthy)'}
  const matrix = []
  for (const state of ['running','exited','paused','restarting','removing','created','dead']) {
    const group = state==='running'?'running':state==='exited'?'stopped':'other'
    for (const status of Object.values(statuses)) matrix.push(row(matrix.length,{group,state,status}))
  }
  const summary = summarizeContainers(matrix)
  assert.equal(summary.combinations.size,35)
  for (const [key,{state,health,count}] of summary.combinations) {
    assert.equal(key,healthOptionKey(state,health))
    assert.equal(count,1)
    assert.deepEqual(view({state,health},null,summary),matrix.filter(r=>r.state===state && r.status===statuses[health]))
  }
  assert.equal(full.combinations.get(healthOptionKey('running','healthy')).count,2)
  assert.deepEqual(view({group:'other',state:'paused',health:'none'}),[rows[6]])
  assert.deepEqual(view({group:'other',state:'exited',health:'none'}),[])
})

test('名称、原镜像含标签和摘要、短 ID 搜索与全部条件取交集，不搜索端口和健康说明',()=>{
  const filters = {group:'running',state:'running',health:'healthy',repository:repo,mapping:'mapped'}
  for (const [query,expected] of [
    ['  WoRKeR-2  ',[rows[0]]],[' API:10 ',[rows[1]]],['@SHA256:ABC',[rows[1]]],['AbCd',[rows[1]]],
    ['registry.INVALID:5000',[rows[1],rows[0]]],['8080',[]],['healthy',[]],['worker-3',[]],
  ]) assert.deepEqual(view({...filters,query}),expected)
  assert.deepEqual(view({...filters,repository:repo.toUpperCase()}),[])
  assert.deepEqual(view({...filters,repository:repo+':2'}),[])
  assert.deepEqual(view({...filters,mapping:'unmapped'}),[])
})

test('默认、三键双向与原实现一致，输入冻结，筛选不改原对象和排序次键',()=>{
  const sources = Object.freeze([row(2,{name:'same'}),row(1,{name:'same'}),...rows.slice(2)])
  const summary = summarizeContainers(sources)
  const ordered = containerList(sources,'','all').matches
  assert.deepEqual(view({},null,summary),ordered)
  for (const column of Object.keys(containerColumns)) {
    for (const descending of [false,true]) {
      const sort = {column,descending}
      const matches = view({repository:repo},sort,summary)
      const expected = sortContainers(ordered,sort).filter(r=>r!==sources[4] && r!==sources[6])
      expected.forEach((item,i)=>assert.equal(matches[i],item))
      assert.equal(matches.length,expected.length)
      assert.ok(matches.indexOf(sources[1])<matches.indexOf(sources[0]))
    }
  }
})

test('交集列表与七列 CSV 同序，保留标签、摘要、原状态、时区及带逗号端口',()=>{
  const filters = {repository:repo,mapping:'mapped',group:'running',health:'healthy',query:'worker'}
  const first = rows[0].id+',worker-2,'+repo+':2,running,Up 1 hour (healthy),'+createdAt+',"'+published+'"\r\n'
  const second = rows[1].id+',Worker-10,'+repo+':10@sha256:abc,running,Up 1 hour (healthy),'+createdAt+',8080->80/tcp\r\n'
  assert.equal(containerCsv(view(filters)),header+second+first)
  for (const column of ['name','image']) {
    const asc = nextSort(null,column)
    assert.equal(containerCsv(view(filters,asc)),header+first+second)
    assert.equal(containerCsv(view(filters,nextSort(asc,column))),header+second+first)
  }
})

test('含引号和公式前缀的异常说明沿用原导出防护',()=>{
  const item = row(7,{status:'=pending, "unknown"',ports:'@bad'})
  const summary = summarizeContainers([item,rows[1]])
  const matches = view({health:'unknown',repository:repo,mapping:'unmapped'},null,summary)
  assert.equal(matches[0],item)
  assert.equal(containerCsv(matches),header+
    `000000000007,worker-7,${repo}:2,running,"'=pending, ""unknown""",${createdAt},'@bad\r\n`)
})

test('异常字段不会传给字符串搜索、状态计数和 CSV，合法分组优先，缺失分组按 state 回退',()=>{
  const invalid = Object.freeze([
    row(1,{id:null,name:false,image:{},group:'__proto__',state:null,status:42,createdAt:[],ports:Symbol()}),
    row(2,{group:undefined,status:null}),row(3,{state:'exited',group:'constructor',status:'Exited (0)'}),
    row(4,{state:'running',group:'other',status:'Up (unhealthy)'}),
    row(5,{state:'new:state',group:null,status:'???'}),
  ])
  const summary = summarizeContainers(invalid)
  assert.deepEqual(summary.groups.other,{...empty,all:3,unknown:2,unhealthy:1})
  assert.equal(summary.groups.stopped.none,1)
  assert.equal(summary.groups.running.unknown,1)
  assert.equal(view({query:'[object Object]'},null,summary).length,0)
  assert.equal(view({query:'worker',health:'unknown'},null,summary).length,2)
  const matches = view({repository:'',state:'',health:'unknown',mapping:'unmapped'},nextSort(null,'state'),summary)
  assert.equal(containerCsv(matches),header+',,,,,,\r\n')
  assert.equal(invalid[0].id,null)
  assert.equal(invalid[1].status,null)
  assert.equal(view({group:'other',state:'running',health:'unhealthy'},null,summary)[0],invalid[3])
})

test('空快照无仓库和原始组合，所有固定项为零，保留任意筛选时 CSV 仅有表头',()=>{
  const summary = summarizeContainers(Object.freeze([]))
  assert.deepEqual(summary.groups,{all:empty,running:empty,stopped:empty,other:empty})
  assert.equal(summary.combinations.size,0)
  assert.equal(summary.repositories.size,0)
  assert.deepEqual(summary.mappings,{all:0,mapped:0,unmapped:0})
  const filters = {query:'api',group:'other',health:'none',state:'paused',repository:cache,mapping:'mapped'}
  for (const choice of [allSummaryFilters,filters]) {
    const result = filterSummaryContainers(summary,choice)
    assert.deepEqual(result.counts,{all:0,running:0,stopped:0,other:0})
    assert.deepEqual(result.matches,[])
    assert.equal(containerCsv(result.matches),header)
  }
})

test('零匹配不缩减全量汇总，清除全部条件后仍按已选排序',()=>{
  const sort = {column:'state',descending:true}
  const prior = structuredClone(full)
  const result = filterSummaryContainers(full,{...allSummaryFilters,group:'other',health:'healthy',repository:cache})
  assert.deepEqual(result.matches,[])
  assert.deepEqual(result.counts,counts)
  assert.deepEqual(containerSummary(result.counts).running,{count:6,percent:67})
  assert.deepEqual(full,prior)
  assert.deepEqual(view(allSummaryFilters,sort),sortContainers(rows,sort))
})

test('刷新重排不改变选择，组合和仓库可消失再出现，同一 ID 按新字段重新计数',()=>{
  const selection = {state:'paused',health:'none',repository:cache,mapping:'unmapped'}
  const before = view(selection)
  const key = healthOptionKey('paused','none')
  const changed = row(7,{image:repo+':3',ports:published})
  const fresh = summarizeContainers([changed,rows[0]])
  assert.deepEqual(before,[rows[6]])
  assert.equal(fresh.combinations.has(key),false)
  assert.equal(fresh.repositories.has(cache),false)
  assert.equal(fresh.mappings.mapped,2)
  assert.deepEqual(view(selection,null,fresh),[])
  assert.deepEqual(view(selection,null,summarizeContainers(rows.toReversed())),before)
  assert.equal(full.combinations.get(key).count,1)
  assert.equal(full.repositories.get(cache),2)
})

test('四组、六种健康选择、三种仓库、三种映射、四个关键词和七种顺序逐项对照',()=>{
  const healthByRow = ['healthy','healthy','unhealthy','starting','unknown','none','none','none','none']
  const orders = [null,...Object.keys(containerColumns).flatMap(column=>[false,true].map(descending=>({column,descending})))]
  const baseline = containerList(rows,'','all').matches
  const ordered = orders.map(sort=>sortContainers(baseline,sort))
  let checks = 0
  for (const group of Object.keys(containerFilters)) for (const health of Object.keys(containerHealthFilters))
    for (const repository of [null,repo,cache]) for (const mapping of ['all','mapped','unmapped'])
      for (const query of ['',' Worker-1 ','aPi:','abcd']) {
        const result = filterSummaryContainers(full,{group,health,repository,mapping,query,state:null})
        assert.deepEqual(result.counts,counts)
        const matches = item=>{
          const i = rows.indexOf(item)
          return (group==='all' || item.group===group) && (health==='all' || healthByRow[i]===health) &&
            (!repository || repository===([4,6].includes(i)?cache:repo)) &&
            (mapping==='all' || [0,1,4].includes(i)===(mapping==='mapped')) &&
            [item.name,item.image,item.id].some(value=>value.toLowerCase().includes(query.trim().toLowerCase()))
        }
        orders.forEach((sort,index)=>{
          const expected = ordered[index].filter(matches)
          const actual = sortContainers(result.matches,sort)
          assert.deepEqual(actual,expected)
          assert.equal(containerCsv(actual),containerCsv(expected))
          checks++
        })
      }
  assert.equal(checks,6048)
})

test('2,048 行逐行比对 1,024 条导出，四位数计数和最长字段不截断',()=>{
  const many = Object.freeze(Array.from({length:2048},(_,i)=>row(i,{image:repo+':'+i,ports:i%2?published:'80/tcp'})))
  const summary = summarizeContainers(many)
  assert.equal(summary.groups.running.healthy,2048)
  assert.equal(summary.repositories.get(repo),2048)
  assert.deepEqual(summary.mappings,{all:2048,mapped:1024,unmapped:1024})
  const matches = view({repository:repo,mapping:'mapped',health:'healthy',query:'worker-'},nextSort(null,'name'),summary)
  assert.deepEqual(matches,many.filter((_,i)=>i%2))
  assert.deepEqual(containerCsv(matches).split('\r\n').slice(1,-1).map(line=>line.split(',')[0]),matches.map(r=>r.id))
  const name = 'a'.repeat(510)
  const long = row(1,{image:name+':1',ports:' '.repeat(2048-published.length)+published})
  assert.equal(view({repository:name,mapping:'mapped'},null,summarizeContainers([long]))[0],long)
})
