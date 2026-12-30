import assert from 'node:assert/strict'
import test from 'node:test'
import {serviceCsv,serviceSummary} from '../src/serviceExport.ts'
import {serviceList,serviceState} from '../src/serviceList.ts'
import {sortServices} from '../src/serviceSort.ts'
import {
  filterServiceCombination,runningPercent,serviceCombinationSummary,serviceIssues,serviceSelectionKey,
} from '../src/serviceSummary.ts'

function unit(name,load='loaded',active='active',sub='running',description='') {
  return Object.freeze({name:name+'.service',load,active,sub,description})
}

const jobs = Object.freeze([
  unit('job-10','loaded','active','running','同步 A'),
  unit('setup','loaded','active','exited','同步完成'),
  unit('job-2','loaded','active','running','同步 B'),
  unit('queue','loaded','activating','start'),
  unit('sync','loaded','failed','dead','同步失败'),
  unit('off','masked','inactive','dead'),
  unit('missing','not-found','inactive','dead'),
  unit('broken','error','failed','failed'),
  unit('config','bad-setting','inactive','dead'),
  unit('other','masked','failed','failed'),
])
const normal = {load:'loaded',active:'active'}
const header = '单元名,加载状态,活动状态,子状态,描述\r\n'
const noIssues = {abnormal:0,failed:0,masked:0,'not-found':0,error:0,'bad-setting':0}

function view(rows,selection='all',query='',filter='all',sort=null) {
  const {counts,matches} = serviceList(rows,query,filter)
  const visible = sortServices(filterServiceCombination(Object.freeze(matches),selection),sort,serviceState)
  return {
    visible, csv:serviceCsv(visible),
    summary:{...serviceSummary(counts),runningPercent:runningPercent(counts),...serviceCombinationSummary(rows)},
  }
}

test('加载 × 活动按首次出现分组，同组的运行与一次性服务合并，子状态仍决定运行中占比',()=>{
  const {summary} = view(jobs)
  assert.deepEqual(summary.combinations,[
    {...normal,count:3},
    {load:'loaded',active:'activating',count:1},
    {load:'loaded',active:'failed',count:1},
    {load:'masked',active:'inactive',count:1},
    {load:'not-found',active:'inactive',count:1},
    {load:'error',active:'failed',count:1},
    {load:'bad-setting',active:'inactive',count:1},
    {load:'masked',active:'failed',count:1},
  ])
  assert.equal(summary.combinations.reduce((sum,pair)=>sum+pair.count,0),jobs.length)
  assert.equal(summary.running,2)
  assert.equal(summary.runningPercent,20)
  assert.equal(summary.failedPercent,30)
  assert.equal(summary.other,2)
})

test('失败与加载异常分别计数，重叠两类的服务在异常总数和清单中只出现一次',()=>{
  const {summary,visible} = view(jobs,'abnormal')
  assert.deepEqual(summary.issues,{abnormal:6,failed:3,masked:2,'not-found':1,error:1,'bad-setting':1})
  assert.equal(summary.issues.failed,summary.failed)
  assert.deepEqual(visible,jobs.slice(4))
  assert.equal(new Set(visible).size,summary.issues.abnormal)
})

test('五种异常均可单独定位，计数与清单一致，按活动和加载字段精确判断',()=>{
  const indices = {failed:[4,7,9],masked:[5,9],'not-found':[6],error:[7],'bad-setting':[8]}
  assert.deepEqual(Object.keys(serviceIssues).sort(),Object.keys(indices).sort())
  for (const [key,expected] of Object.entries(indices)) {
    const {summary,visible} = view(jobs,key)
    assert.deepEqual(visible,expected.map(i=>jobs[i]))
    assert.equal(summary.issues[key],visible.length)
  }
})

test('过渡、普通停止、未知和相似状态不报异常，不从名称、描述或子状态推断失败',()=>{
  const rows = [
    unit('masked','loaded','inactive','failed','error not-found'),
    unit('failed','failed','masked','error','bad-setting'),
    unit('next','masked-extra','failed-later','dead'),
    unit('case','MASKED','FAILED','failed'),unit('blank','','',''),
    unit('stop','loaded','deactivating','stop'),unit('reload','loaded','reloading','running'),
    unit('weird','constructor','__proto__','running'),unit('setup','loaded','active','exited'),
  ]
  const {summary,visible} = view(rows,'abnormal')
  assert.deepEqual(summary.issues,noIssues)
  assert.equal(summary.runningPercent,0)
  assert.deepEqual(visible,[])
  assert.equal(summary.combinations.length,rows.length)
  for (const row of rows) assert.deepEqual(filterServiceCombination(rows,row),[row])
})

test('加载异常不改写活动分类，只有 active/running 计入运行中',()=>{
  const rows = [unit('a','masked'),unit('b','not-found','active','exited'),unit('c','loaded','reloading','running')]
  const {summary,visible} = view(rows,'abnormal','','running')
  assert.deepEqual(visible,[rows[0]])
  assert.equal(summary.runningPercent,33)
  assert.equal(summary.issues.abnormal,2)
  assert.equal(summary.failed,0)
})

test('运行中占比沿用全量分母和整数四舍五入，包括半点、很小比例及两端',()=>{
  for (const [running,all,expected] of [[0,4,0],[1,8,13],[29,200,15],[2,3,67],[1,2048,0],[5,5,100]]) {
    const rows = Array.from({length:all},(_,i)=>unit('job-'+i,'loaded','active',i<running?'running':'exited'))
    const {counts,matches} = serviceList(rows,'no-match','failed')
    assert.equal(matches.length,0)
    assert.equal(runningPercent(Object.freeze(counts)),expected,running+'/'+all)
  }
})

test('组合键只看二元组，与固定选项、特殊字符、相同拼接文本和交换字段区分',()=>{
  const rows = [
    unit('one','a/b','c'),unit('two','a','b/c'),unit('three','c','a/b'),
    unit('four','a × b','c'),unit('five','a','b × c'),unit('six','all','abnormal'),
    unit('seven','__proto__','constructor'),unit('eight','"','\\'),
  ]
  const options = ['all','abnormal',...Object.keys(serviceIssues),...rows]
  assert.equal(new Set(options.map(serviceSelectionKey)).size,options.length)
  for (const pair of serviceCombinationSummary(rows).combinations) {
    const [match] = filterServiceCombination(rows,pair)
    assert.equal(serviceSelectionKey(match),serviceSelectionKey({...pair,count:42}))
    assert.equal(pair.count,1)
  }
})

test('名称或描述忽略大小写按字面搜索，再与状态、组合取交集，零匹配仍保留全量汇总',()=>{
  const rows = [...jobs,unit('more','other','active','running','同步 [x]')]
  const {summary} = view(rows)
  for (const [query,filter,expected] of [
    ['  JOB-  ','running',[jobs[0],jobs[2]]],['  同步 b  ','all',[jobs[2]]],
    ['同步','other',[jobs[1]]],['同步','failed',[]],['[x]','running',[]],['.*','all',[]],
    ['loaded','all',[]],['  ','all',jobs.slice(0,3)],
  ]) {
    const result = view(rows,normal,query,filter)
    assert.deepEqual(result.visible,expected)
    assert.deepEqual(result.summary,summary)
    if (!expected.length) assert.equal(result.csv,header)
  }
})

test('异常筛选与现有条件取交集，状态排序与默认原序均只作用于匹配行',()=>{
  const expected = [jobs[7],jobs[9],jobs[4],jobs[8],jobs[6],jobs[5]]
  for (const descending of [false,true]) {
    const {visible,csv} = view(jobs,'abnormal','','all',{column:'state',descending})
    const ordered = descending ? [...expected.slice(3),...expected.slice(0,3)] : expected
    assert.deepEqual(visible,ordered)
    assert.equal(csv,serviceCsv(ordered))
  }
  assert.deepEqual(view(jobs,'abnormal').visible,jobs.slice(4))
  assert.deepEqual(view(jobs,'masked','OTH','failed').visible,[jobs[9]])
  assert.deepEqual(view(jobs,'not-found','','failed').visible,[])
  assert.deepEqual(view(jobs,'all','同步','failed').visible,[jobs[4]])
})

test('同一组合中运行中和已退出按状态分组，单元名自然升降序与五列 CSV 严格一致',()=>{
  const ascending = [jobs[2],jobs[0],jobs[1]]
  for (const [column,descending,expected] of [
    ['state',false,ascending],['state',true,[jobs[1],jobs[2],jobs[0]]],
    ['name',false,ascending],['name',true,ascending.toReversed()],
  ]) {
    const {visible,csv} = view(jobs,normal,'同步','all',{column,descending})
    assert.deepEqual(visible,expected)
    assert.equal(csv,header+expected.map(r=>[r.name,r.load,r.active,r.sub,r.description].join(',')+'\r\n').join(''))
  }
  const initial = view(jobs,normal)
  assert.deepEqual(initial.visible,jobs.slice(0,3))
  assert.equal(initial.visible[0],jobs[0])
})

test('异常组合的导出仍只取五个原字段，保留空描述、转义换行与公式防护',()=>{
  const row = Object.freeze({...unit('bad','error','failed','dead','=A,"B"\nC'),extra:'不导出'})
  const {csv} = view([row,...jobs],{load:'error',active:'failed'})
  assert.equal(csv,header+`bad.service,error,failed,dead,"'=A,""B""\nC"\r\nbroken.service,error,failed,failed,\r\n`)
})

test('刷新重排或变更数量后按原组合重新匹配，组合消失时不回退到全部，恢复后再次命中',()=>{
  const previous = view(jobs).summary.combinations[0]
  const reordered = view(jobs.toReversed(),previous)
  assert.deepEqual(reordered.visible,jobs.slice(0,3).toReversed())
  const missing = view(jobs.slice(3),previous)
  assert.deepEqual(missing.visible,[])
  assert.equal(missing.summary.all,7)
  assert.equal(missing.csv,header)
  const next = view([jobs[8],jobs[2]],previous)
  assert.deepEqual(next.visible,[jobs[2]])
  assert.equal(next.summary.combinations[1].count,1)
  assert.equal(previous.count,3)
})

test('空快照无组合、异常和占比，所有选项均零匹配，导出函数只返回表头',()=>{
  for (const selection of ['all','abnormal',...Object.keys(serviceIssues),normal]) {
    const {summary,visible,csv} = view(Object.freeze([]),selection)
    assert.deepEqual(summary,{all:0,running:0,failed:0,stopped:0,other:0,failedPercent:0,runningPercent:0,
      combinations:[],issues:noIssues})
    assert.deepEqual(visible,[])
    assert.equal(csv,header)
  }
})

test('2,048 项冻结快照中 1,024 个匹配服务的列表与 CSV 逐行同序，长状态不截断',()=>{
  const load = 'x'.repeat(64)
  const rows = Object.freeze(Array.from({length:2048},(_,i)=>unit('task-'+i,i%2?'masked':load)))
  const {summary,visible,csv} = view(rows,{load,active:'active'},'TASK','running',{column:'name',descending:true})
  assert.equal(summary.issues.abnormal,1024)
  assert.equal(summary.runningPercent,100)
  assert.deepEqual(summary.combinations,[{load,active:'active',count:1024},{load:'masked',active:'active',count:1024}])
  assert.equal(visible.length,1024)
  const lines = csv.slice(header.length).split('\r\n')
  assert.equal(lines.length,1025)
  assert.equal(lines.pop(),'')
  for (const [i,line] of lines.entries()) {
    const expected = rows[2046-2*i]
    assert.equal(visible[i],expected)
    assert.equal(line,expected.name+','+load+',active,running,')
  }
})

test('2,048 种不同组合无遗漏，重排后选中最后一种仍定位到原服务',()=>{
  const rows = Array.from({length:2048},(_,i)=>unit('job-'+i,'load-'+(i%32),'state-'+Math.floor(i/32),'dead'))
  const {combinations,issues} = serviceCombinationSummary(rows)
  assert.equal(combinations.length,2048)
  assert.equal(new Set(combinations.map(serviceSelectionKey)).size,2048)
  assert.ok(combinations.every(pair=>pair.count===1))
  assert.deepEqual(issues,noIssues)
  const {visible,csv} = view(rows.toReversed(),combinations.at(-1),'JOB','other')
  assert.deepEqual(visible,[rows.at(-1)])
  assert.equal(csv,header+'job-2047.service,load-31,state-63,dead,\r\n')
})
