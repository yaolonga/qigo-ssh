import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { favoritesFirst, pruneSnippetFavorites } from '../src/snippetFavorites.ts'
import { sortSnippets } from '../src/snippetSort.ts'
import { snippetCatalogCsv, snippetSummary } from '../src/snippetStats.ts'

// Node 22 needs the extensions that Vite supplies for these two imports.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./snippet'||id==='./commandText'?id+'.ts':id,ctx) }"
))
const { filterSnippets, snippetFilters } = await import('../src/snippetFilter.ts')
const { examples, previewSnippets, serializeSnippets, snippetLimit } = await import('../src/snippet.ts')

const row = (id,name,command,description)=>Object.freeze({id,name,command,description,updatedAt:123456})
const library = Object.freeze([
  row('a','任务10','echo Disk','  本地  '),
  row('b','DISK','echo one',''),
  row('c','任务2','echo two','Disk 检查'),
  row('d','任务2','echo disk',' \u3000\u00a0 '),
  row('e','任务1','echo three','本地'),
])
const ids = rows=>rows.map(r=>r.id)
const matched = (query,filter)=>ids(filterSnippets(library,query,filter).matches)
const counts = rows=>{
  const summary = snippetSummary(rows)
  return snippetFilters.map(option=>summary[option.count])
}

test('默认全部，空白搜索不激活筛选，重名项保留原对象和库序',()=>{
  for (const query of ['',' \t\u3000 ']) {
    const {matches,builtins,active} = filterSnippets(library,query)
    assert.equal(active,false)
    assert.deepEqual(ids(matches),['a','b','c','d','e'])
    matches.forEach((item,i)=>assert.equal(item,library[i]))
    assert.deepEqual(builtins,examples)
  }
})

test('有说明和无说明逐行互补，空串、普通空格、全角及不换行空格均归无说明',()=>{
  const descriptions = ['',' ','\u3000','\u00a0','\t \uFEFF','  用途  ','🚢','\u200b']
  const rows = descriptions.map((description,i)=>row(i,'同名','echo',description))
  const yes = filterSnippets(rows,'','with')
  const no = filterSnippets(rows,'','without')
  assert.equal(yes.active,true)
  assert.equal(no.active,true)
  assert.deepEqual(ids(yes.matches),[5,6,7])
  assert.deepEqual(ids(no.matches),[0,1,2,3,4])
  assert.deepEqual(counts(rows),[rows.length,yes.matches.length,no.matches.length])
  assert.deepEqual(rows.map(r=>r.description),descriptions)
})

test('关键词去首尾空白、忽略大小写，按名称、命令或说明与所选条件逐条取交集',()=>{
  assert.deepEqual(matched('  DiSk\u3000','all'),['a','b','c','d'])
  assert.deepEqual(matched('  DiSk\u3000','with'),['a','c'])
  assert.deepEqual(matched('  DiSk\u3000','without'),['b','d'])
  assert.deepEqual(matched('任务2','with'),['c'])
  assert.deepEqual(matched('任务2','without'),['d'])
  assert.deepEqual(matched('检查','without'),[])
  assert.deepEqual(matched('echo one','with'),[])
})

test('连续字面匹配，不拼接字段、不折叠内部空格、不查 ID 或更新时间',()=>{
  const rows = [row('hidden-id','AB','CD [x].*','EF  GH')]
  for (const query of ['BC','AB CD','EF GH','hidden-id','123456','^AB','[x].+$']) {
    assert.deepEqual(filterSnippets(rows,query,'with').matches,[])
  }
  for (const query of ['[x].*','ef  gh']) {
    assert.deepEqual(filterSnippets(rows,query,'with').matches,rows)
  }
})

test('下拉选项对应完整个人库的三项汇总，部分命中、零匹配、同名行都不缩减计数',()=>{
  assert.deepEqual(snippetFilters.map(({value,label})=>[value,label]),
    [['all','全部'],['with','有说明'],['without','无说明']])
  const totals = counts(library)
  assert.deepEqual(totals,[5,3,2])
  for (const [i,{value}] of snippetFilters.entries()) {
    assert.equal(filterSnippets(library,'',value).matches.length,totals[i])
    assert.equal(matched('任务2',value).length,[2,1,1][i])
    assert.equal(matched('disk',value).length,[4,2,2][i])
    assert.deepEqual(matched('不存在',value),[])
    assert.deepEqual(counts(library),totals)
  }
})

test('内置示例只按关键词筛选并保持原序，同名个人片段独立匹配和计数',()=>{
  const rows = [row('own',examples[0].name,examples[0].command,'')]
  assert.deepEqual(counts(rows),[1,0,1])
  for (const {value} of snippetFilters) {
    const {matches,builtins} = filterSnippets(rows,'空间',value)
    assert.deepEqual(matches,value==='with'?[]:rows)
    assert.deepEqual(builtins,[examples[0],examples[1]])
    assert.deepEqual(filterSnippets(rows,' UPTIME ',value).builtins,[examples[2]])
    assert.deepEqual(filterSnippets(rows,'查看',value).builtins,examples)
  }
})

test('个人库未加载与已加载空数组可区分，两者均能搜索内置示例',()=>{
  assert.deepEqual(counts([]),[0,0,0])
  for (const {value} of snippetFilters) {
    const pending = filterSnippets(undefined,'TCP',value)
    const empty = filterSnippets([],'TCP',value)
    assert.equal(pending.matches,undefined)
    assert.deepEqual(empty.matches,[])
    assert.deepEqual(pending.builtins,[examples[3]])
    assert.deepEqual(empty.builtins,pending.builtins)
  }
})

test('仅说明、仅关键词或交集零匹配都可识别，清除后恢复个人库和全部示例',()=>{
  const rows = [library[0]]
  for (const [query,filter] of [['','without'],['无结果','all'],['disk','without']]) {
    const result = filterSnippets(rows,query,filter)
    assert.deepEqual(result.matches,[])
    assert.equal(result.active,true)
  }
  const cleared = filterSnippets(rows,'','all')
  assert.equal(cleared.active,false)
  assert.deepEqual(cleared.matches,rows)
  assert.deepEqual(cleared.builtins,examples)
})

test('先取交集，再排序和收藏分组，隐藏的收藏保留且不回流',()=>{
  const favorites = pruneSnippetFavorites(new Set(['a','d','e']),library)
  const {matches} = filterSnippets(library,'echo','with')
  assert.deepEqual(ids(matches),['a','c','e'])
  const byName = sortSnippets(matches,{column:'name',descending:false})
  assert.deepEqual(ids(byName),['e','c','a'])
  assert.deepEqual(ids(favoritesFirst(byName,favorites)),['e','a','c'])
  const byLength = sortSnippets(matches,{column:'length',descending:false})
  assert.deepEqual(ids(favoritesFirst(byLength,favorites)),['a','e','c'])
  assert.deepEqual(ids(favoritesFirst(filterSnippets(library,'','without').matches,favorites)),['d','b'])
  assert.equal(favorites.size,3)
  assert.deepEqual(ids(library),['a','b','c','d','e'])
})

test('筛选和重排不改变全库 JSON、CSV 及汇总，隐藏名称仍参与导入查重',()=>{
  const json = serializeSnippets(library)
  const csv = snippetCatalogCsv(library)
  const summary = snippetSummary(library)
  const {matches} = filterSnippets(library,'任务','with')
  assert.deepEqual(ids(sortSnippets(matches,{column:'name',descending:false})),['e','c','a'])
  assert.deepEqual(matched('不存在','without'),[])
  assert.equal(serializeSnippets(library),json)
  assert.equal(snippetCatalogCsv(library),csv)
  assert.deepEqual(snippetSummary(library),summary)
  assert.equal(summary.duplicateGroups,1)
  const data = serializeSnippets([{...library[1],name:' DISK '},examples[0]])
  const preview = previewSnippets(new TextEncoder().encode(data).buffer,library)
  assert.deepEqual(preview.rows.map(r=>r.kind),['skipped','ready'])
})

test('编辑补写或清空说明、导入及删除后按最新全库重新分组',()=>{
  const updated = [{...library[1],description:'新说明'},{...library[0],description:' '},...library.slice(2)]
  const next = [row('f','新增','echo new','已导入'),...updated.filter(r=>r.id!=='d')]
  assert.deepEqual(counts(next),[5,4,1])
  assert.deepEqual(ids(filterSnippets(next,'disk','with').matches),['b','c'])
  assert.deepEqual(ids(filterSnippets(next,'','without').matches),['a'])
  assert.deepEqual(ids(filterSnippets(next,'','with').matches),['f','b','c','e'])
})

test('21,000 条合成记录按全库计数，筛选保留所有交集行的对象和次序',()=>{
  const rows = Array.from({length:snippetLimit},(_,i)=>row(i,'批次',i%3?'echo':'命中',i%2?'说明':'\u3000'))
  assert.deepEqual(counts(rows),[21000,10500,10500])
  const {matches} = filterSnippets(rows,'命中','without')
  assert.equal(matches.length,3500)
  matches.forEach((item,i)=>assert.equal(item,rows[6*i]))
})
