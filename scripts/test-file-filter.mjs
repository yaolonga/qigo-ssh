import assert from 'node:assert/strict'
import test from 'node:test'
import {fileFilters,fileSelection,filterFiles,withFileKind} from '../src/fileFilter.ts'
import {fileListCsv,fileListSummary} from '../src/fileListSummary.ts'
import {selectedPercent,sortFiles,withFileSize} from '../src/fileSort.ts'

const entry = (name,kind,size=0,modified=null)=>Object.freeze({name,kind,size,modified})
const entries = Object.freeze([
  entry('Log-2.txt','file',2,0),
  entry('logs','dir',512),
  entry('log-link','other',1024),
  entry('LOG-10.txt','file',10,1),
  entry('数据','dir'),
  entry('empty','file'),
  entry('old.log','symlink',2048),
])
const totals = {all:7,dir:2,file:3,other:2}
const names = rows=>rows.map(row=>row.name)
const matches = (query,filter)=>filterFiles(entries,query,filter).matches

test('全部保留原序和已知条目引用，三个类型分组覆盖完整列表',()=>{
  assert.deepEqual(fileFilters,{all:'全部',dir:'目录',file:'普通文件',other:'其他'})
  const all = matches('','all')
  assert.deepEqual(names(all),names(entries))
  for (const [i,row] of entries.slice(0,-1).entries()) assert.equal(all[i],row)
  assert.deepEqual(names(matches('','dir')),['logs','数据'])
  assert.deepEqual(names(matches('','file')),['Log-2.txt','LOG-10.txt','empty'])
  assert.deepEqual(names(matches('','other')),['log-link','old.log'])
})

test('未知、缺失和同名对象属性的 kind 归其他，原始条目不变且不能勾选',()=>{
  const kinds = ['link','FILE','all','__proto__','constructor','toString','',null,undefined]
  const rows = kinds.map((kind,i)=>entry('entry-'+i,kind,10))
  const {matches,counts} = filterFiles(rows,'','other')
  assert.deepEqual(counts,{all:kinds.length,dir:0,file:0,other:kinds.length})
  assert.deepEqual(matches,rows.map(row=>({...row,kind:'other'})))
  assert.deepEqual(rows.map(row=>row.kind),kinds)
  const selected = new Set(names(rows))
  assert.deepEqual(fileSelection(rows,matches,selected),{files:[],chosen:[],hidden:0})
  const summary = fileListSummary(rows.map(withFileKind),selected)
  assert.equal(summary.counts.other,kinds.length)
  assert.equal(summary.totalBytes,0n)
  assert.equal(summary.selectedCount,0)
  assert.equal(summary.largest,null)
  assert.equal(fileListCsv(matches).split('\r\n')[1],'entry-0,other,,')
})

test('类型与文件名搜索取交集，忽略首尾空白和大小写，保留非英文名称',()=>{
  const query = ' \tLoG\n'
  assert.deepEqual(names(matches(query,'all')),['Log-2.txt','logs','log-link','LOG-10.txt','old.log'])
  assert.deepEqual(names(matches(query,'file')),['Log-2.txt','LOG-10.txt'])
  assert.deepEqual(names(matches(query,'dir')),['logs'])
  assert.deepEqual(names(matches(query,'other')),['log-link','old.log'])
  assert.deepEqual(names(matches('据','dir')),['数据'])
  assert.deepEqual(matches('据','file'),[])
  assert.deepEqual(matches(' \t\n','dir'),matches('','dir'))
})

test('只在名称中按连续字面匹配，保留内部空格，不解释特殊字符',()=>{
  const rows = [entry('a  b[1].*','file'),entry('a b1','file',8765,9876)]
  for (const query of ['A  B','[1]','.*']) assert.deepEqual(filterFiles(rows,query,'all').matches,[rows[0]])
  for (const query of ['file','8765','9876','a.*b']) assert.deepEqual(filterFiles(rows,query,'all').matches,[])
})

test('所有下拉计数独立于类型、搜索、零匹配和上一次调用',()=>{
  for (const filter of Object.keys(fileFilters)) {
    for (const query of ['','log','-10','不存在']) {
      const {counts} = filterFiles(entries,query,filter)
      assert.deepEqual(counts,totals)
      counts.file = -1
    }
  }
  assert.deepEqual(filterFiles(entries,'','all').counts,totals)
})

test('零匹配可同时清空名称和类型，恢复所有条目并沿用排序',()=>{
  const sort = {column:'name',descending:true}
  assert.equal(sortFiles(matches('empty','dir'),sort).length,0)
  assert.deepEqual(names(sortFiles(matches('','all'),sort)),
    ['数据','logs','old.log','log-link','empty','Log-2.txt','LOG-10.txt'])
  assert.deepEqual(names(matches('','all')),names(entries))
})

test('四列清单只导出排序后的匹配行，保留零时间和未选项，原序不变',()=>{
  const filtered = matches('log','file')
  const rows = sortFiles(filtered,{column:'size',descending:true})
  assert.equal(fileListCsv(rows.map(withFileSize)),
    '名称,类型,大小 (B),修改时间 (UTC)\r\nLOG-10.txt,file,10,1970-01-01T00:00:01.000Z\r\nLog-2.txt,file,2,1970-01-01T00:00:00.000Z\r\n')
  assert.deepEqual(names(sortFiles(filtered,null)),['Log-2.txt','LOG-10.txt'])
  assert.equal(fileListCsv(matches('log','other')).split('\r\n').slice(1).join('|'),
    'log-link,other,,|old.log,other,,|')
})

test('筛选后仍统一处理异常大小、公式前缀和 CSV 转义，保留原始下载参数',()=>{
  const file = entry('=demo,"a"','file',-1)
  const source = [entry('demo','dir'),file,entry('hidden','file',5)]
  const {matches} = filterFiles(source,'demo','file')
  assert.equal(fileListCsv(matches.map(withFileSize)).split('\r\n')[1],`"'=demo,""a""",file,0,`)
  const {chosen} = fileSelection(source,matches,new Set([file.name]))
  assert.equal(chosen[0],file)
  assert.equal(chosen[0].size,-1)
})

test('已选可部分或全部隐藏，批量下载始终按目录原序且排除失效名称与非普通文件',()=>{
  const selected = new Set(['LOG-10.txt','logs','Log-2.txt','log-link','old.log','gone'])
  const original = [...selected]
  for (const [query,filter,hidden] of [['log','file',0],['-10','all',1],['','dir',2],['','other',2],['none','all',2]]) {
    const rows = sortFiles(matches(query,filter),{column:'size',descending:true})
    const selection = fileSelection(entries,rows,selected)
    assert.deepEqual(names(selection.files),['Log-2.txt','LOG-10.txt','empty'])
    assert.deepEqual(names(selection.chosen),['Log-2.txt','LOG-10.txt'])
    assert.equal(selection.hidden,hidden)
  }
  assert.deepEqual([...selected],original)
})

test('全选包含筛选隐藏和零字节文件，目录汇总、最大文件和勾选分母保持全量',()=>{
  const visible = matches('-2','file')
  const {files} = fileSelection(entries,visible,new Set())
  const all = new Set(names(files))
  assert.equal(fileSelection(entries,visible,all).hidden,2)
  const full = entries.map(row=>withFileSize(withFileKind(row)))
  const summary = fileListSummary(full,all)
  assert.deepEqual(summary.counts,{dir:2,file:3,other:2})
  assert.equal(summary.total,7)
  assert.deepEqual(summary.largest,{name:'LOG-10.txt',size:10})
  assert.equal(summary.totalBytes,12n)
  assert.equal(summary.selectedCount,3)
  assert.equal(selectedPercent(summary),100)
  assert.equal(selectedPercent(fileListSummary(full,new Set(names(visible)))),17)
})

test('空目录的四类计数均为零，残留勾选不会生成隐藏提示',()=>{
  for (const filter of Object.keys(fileFilters)) {
    for (const query of ['','log']) {
      assert.deepEqual(filterFiles([],query,filter),{counts:{all:0,dir:0,file:0,other:0},matches:[]})
    }
  }
  assert.deepEqual(fileSelection([],[],new Set(['gone'])),{files:[],chosen:[],hidden:0})
})

test('满 1000 条的列表可筛到末尾长名称，计数及全选覆盖滚动区外的文件',()=>{
  const tail = '日志'.repeat(60)+'-END'
  const rows = Array.from({length:999},(_,i)=>entry('demo-'+i,'file',i))
  rows.push(entry(tail,'file',1))
  const {matches,counts} = filterFiles(rows,' -end ','file')
  assert.deepEqual(counts,{all:1000,dir:0,file:1000,other:0})
  assert.deepEqual(matches,[rows.at(-1)])
  const {chosen,hidden} = fileSelection(rows,matches,new Set(names(rows)))
  assert.equal(chosen.length,1000)
  assert.equal(hidden,999)
})
