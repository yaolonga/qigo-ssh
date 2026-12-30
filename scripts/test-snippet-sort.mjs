import assert from 'node:assert/strict'
import test from 'node:test'
import { favoritesFirst } from '../src/snippetFavorites.ts'
import { nextSnippetSort, sortSnippets } from '../src/snippetSort.ts'
import { snippetCatalogCsv, snippetSummary } from '../src/snippetStats.ts'

const row = (id,name,command,updatedAt=0)=>Object.freeze({id,name,command,description:'',updatedAt})
const ids = rows=>rows.map(r=>r.id)
const ordered = (rows,column,descending=false)=>ids(sortSnippets(rows,{column,descending}))
const columns = ['name','length']
const sorts = columns.flatMap(column=>[{column,descending:false},{column,descending:true}])
const library = Object.freeze([
  row('z','任务10','abcd',9),
  row('b','任务2','abc',8),
  row('a','任务10','xy',7),
  row('c','任务1',' 🚢 ',6),
  row('d','任务3','x',5),
])

test('首次选键和换键均从升序开始，重复选择同键双向切换',()=>{
  for (const column of columns) {
    const asc = Object.freeze(nextSnippetSort(null,column))
    const desc = nextSnippetSort(asc,column)
    assert.deepEqual(asc,{column,descending:false})
    assert.deepEqual(desc,{column,descending:true})
    assert.deepEqual(nextSnippetSort(desc,column),asc)
    for (const previous of sorts.filter(s=>s.column!==column)) {
      assert.deepEqual(nextSnippetSort(previous,column),asc)
    }
  }
})

test('默认及恢复原序直接使用输入顺序，不按更新时间或 ID 重新排列',()=>{
  const matches = Object.freeze([library[3],library[1],library[0]])
  assert.deepEqual(ids(sortSnippets(matches)),['c','b','z'])
  for (const sort of sorts) {
    const result = sortSnippets(matches,sort)
    assert.notEqual(result,matches)
    assert.equal(result.length,matches.length)
    assert.ok(matches.every(item=>result.includes(item)))
    assert.deepEqual(ids(sortSnippets(matches,null)),['c','b','z'])
  }
})

test('名称按多段数字自然升降序，中文前缀和超过安全整数的数字段均可比较',()=>{
  const names = ['任务10-2','任务2-10','任务2-2','任务2-9007199254740993','任务2-9007199254740992']
  const rows = names.map((name,i)=>row(i,name,'x'))
  assert.deepEqual(ordered(rows,'name'),[2,1,4,3,0])
  assert.deepEqual(ordered(rows,'name',true),[0,3,4,1,2])
})

test('重名和前导零等价的名称双向保留输入顺序，忽略命令长度和 ID',()=>{
  const rows = [row('z','job02','xx'),row('m','job10','x'),row('a','job2','x'),row('c','job02','xxx')]
  assert.deepEqual(ordered(rows,'name'),['z','a','c','m'])
  assert.deepEqual(ordered(rows,'name',true),['m','z','a','c'])
  assert.deepEqual(ordered([...rows].reverse(),'name',true),['m','c','a','z'])
})

test('命令长度按数值升降序，等长时保留库序，不追加名称排序',()=>{
  assert.deepEqual(ordered(library,'length'),['d','a','b','c','z'])
  assert.deepEqual(ordered(library,'length',true),['z','b','c','a','d'])
  const rows = [10,2,100,9].map(n=>row(n,'同名','x'.repeat(n)))
  assert.deepEqual(ordered(rows,'length'),[2,9,10,100])
  assert.deepEqual(ordered(rows,'length',true),[100,10,9,2])
})

test('与目录逐行核对码点数，保留首尾空格，组合字符和零宽连接符分别计数',()=>{
  const rows = [' 🚢 ','e\u0301','👩‍💻','🚢','中','é','  x  '].map((command,i)=>row(i,'条目'+i,command))
  assert.deepEqual(ordered(rows,'length'),[3,4,5,1,0,2,6])
  assert.deepEqual(ordered(rows,'length',true),[6,0,2,1,3,4,5])
  const sorted = sortSnippets(rows,{column:'length',descending:false})
  const lengths = snippetCatalogCsv(sorted).trimEnd().split('\r\n').slice(1).map(line=>Number(line.split(',')[2]))
  assert.deepEqual(lengths,[1,1,1,2,3,3,5])
})

test('同为 4096 字节的命令按字符数区分，长度相同而字节数不同时稳定',()=>{
  const rows = [row('long','a','x'.repeat(4096)),row('boat','c','🚢'.repeat(1024)),row('text','b','x'.repeat(1024))]
  assert.deepEqual(ordered(rows,'length'),['boat','text','long'])
  assert.deepEqual(ordered(rows,'length',true),['long','boat','text'])
})

test('默认收藏优先保留两组库序，显式排序后收藏仍在前，两组各自升降序',()=>{
  const stars = new Set(['c','z','d'])
  const grouped = sort=>ids(favoritesFirst(sortSnippets(library,sort),stars))
  assert.deepEqual(grouped(null),['z','c','d','b','a'])
  assert.deepEqual(grouped({column:'name',descending:false}),['c','d','z','b','a'])
  assert.deepEqual(grouped({column:'name',descending:true}),['z','d','c','a','b'])
  assert.deepEqual(grouped({column:'length',descending:false}),['d','c','z','a','b'])
  assert.deepEqual(grouped({column:'length',descending:true}),['z','c','d','b','a'])
  assert.deepEqual(ordered(library,'name'),['c','b','d','z','a'])
  assert.deepEqual([...stars],['c','z','d'])
})

test('同名片段按 ID 单独收藏，组内并列顺序与收藏操作次序无关',()=>{
  const rows = ['z','c','a','b'].map(id=>row(id,'重复','x'))
  const stars = new Set(['b','c'])
  for (const sort of sorts) {
    assert.deepEqual(ids(favoritesFirst(sortSnippets(rows,sort),stars)),['c','b','z','a'])
  }
})

test('只对命中项排序，隐藏的收藏不回流，全库汇总和目录保持原序',()=>{
  const summary = snippetSummary(library)
  const csv = snippetCatalogCsv(library)
  const matches = library.filter(r=>r.name.includes('1'))
  const stars = new Set(['b','a'])
  const sorted = sortSnippets(matches,{column:'name',descending:false})
  assert.deepEqual(ids(favoritesFirst(sorted,stars)),['a','c','z'])
  assert.deepEqual(ids(sorted),['c','z','a'])
  assert.deepEqual(ids(matches),['z','a','c'])
  assert.deepEqual(ids(library),['z','b','a','c','d'])
  assert.deepEqual(snippetSummary(library),summary)
  assert.equal(snippetCatalogCsv(library),csv)
})

test('空库、零匹配及单条结果支持原序与两键双向排序，收藏分组不补行',()=>{
  const stars = new Set(['z'])
  for (const sort of [null,...sorts]) {
    const empty = sortSnippets(Object.freeze([]),sort)
    assert.deepEqual(empty,[])
    assert.deepEqual(favoritesFirst(empty,stars),[])
    const single = sortSnippets([library[0]],sort)
    assert.equal(single[0],library[0])
    assert.deepEqual(favoritesFirst(single,stars),[library[0]])
  }
})

test('编辑后沿用排序，恢复原序取更新后的库序',()=>{
  const sort = {column:'length',descending:true}
  const edited = row('c','改名','x',10)
  const updated = [edited,...library.filter(r=>r.id!==edited.id)]
  assert.deepEqual(ids(sortSnippets(library,sort)),['z','b','c','a','d'])
  assert.deepEqual(ids(sortSnippets(updated,sort)),['z','b','a','c','d'])
  assert.deepEqual(ids(sortSnippets(updated,null)),['c','z','b','a','d'])
})

test('21,000 条交错等长记录降序时组内保序，所有原对象恰好出现一次',()=>{
  const rows = Array.from({length:21_000},(_,i)=>row(i,'批次'+i,i%2?'xx':'x'))
  const sorted = sortSnippets(rows,{column:'length',descending:true})
  assert.equal(sorted.length,rows.length)
  const half = rows.length/2
  for (let i=0;i<half;i++) {
    assert.equal(sorted[i],rows[2*i+1])
    assert.equal(sorted[i+half],rows[2*i])
  }
})
