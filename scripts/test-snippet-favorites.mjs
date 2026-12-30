import assert from 'node:assert/strict'
import test from 'node:test'
import {
  favoritesFirst, parseSnippetFavorites, pruneSnippetFavorites, serializeSnippetFavorites, toggleSnippetFavorite,
} from '../src/snippetFavorites.ts'

const list = (...ids) => Object.freeze(ids.map(id=>Object.freeze({id})))
const idsOf = rows => rows.map(row=>row.id)

test('缺失、空白、损坏的 JSON 和非数组顶层都按空集合处理',()=>{
  for (const value of [null,'','  ','[','["a",]','not json','null','true','42','"a"','{"id":"a"}']) {
    assert.deepEqual(parseSnippetFavorites(value),new Set())
  }
})

test('数组去重，忽略空白 ID、非字符串和嵌套值，不做类型转换',()=>{
  const raw = JSON.stringify(['a',null,1,'A','a','',' \t',true,{id:'b'},['c'],'1','__proto__'])
  assert.deepEqual([...parseSnippetFavorites(raw)],['a','A','1','__proto__'])
})

test('序列化只包含 ID 字符串数组，转义字符可往返',()=>{
  const ids = new Set(['片段甲','a"b','c\\d'])
  const raw = serializeSnippetFavorites(ids)
  assert.deepEqual(JSON.parse(raw),[...ids])
  assert.deepEqual(parseSnippetFavorites(raw),ids)
})

test('写入时也跳过误传的对象、非字符串和空白 ID，不序列化片段对象',()=>{
  const row = {id:'b',toJSON(){throw Error('不应序列化整条记录')}}
  const ids = new Set(['a',row,null,123,'','  '])
  assert.equal(serializeSnippetFavorites(ids),'["a"]')
})

test('未保存的空 ID 和无效 ID 不能加入收藏',()=>{
  const ids = new Set(['a'])
  for (const id of ['', '  ',null,1,{id:'b'}]) {
    assert.deepEqual(toggleSnippetFavorite(ids,id),new Set(['a']))
  }
})

test('从空集合收藏、取消及重复切换，不修改原集合或其他收藏',()=>{
  const empty = new Set()
  const first = toggleSnippetFavorite(empty,'a')
  const both = toggleSnippetFavorite(first,'b')
  const remaining = toggleSnippetFavorite(both,'a')
  assert.deepEqual(toggleSnippetFavorite(remaining,'a'),both)
  assert.deepEqual(toggleSnippetFavorite(remaining,'b'),empty)
  assert.deepEqual(remaining,new Set(['b']))
  assert.deepEqual(both,new Set(['a','b']))
  assert.deepEqual(first,new Set(['a']))
  assert.equal(empty.size,0)
})

test('收藏顺序与库序相反时，两组仍各自保持库序，原数组及行对象不变',()=>{
  const rows = list('z','b','c','a','d','e')
  const ids = new Set(['e','a','b'])
  const sorted = favoritesFirst(rows,ids)
  assert.deepEqual(idsOf(sorted),['b','a','e','z','c','d'])
  assert.deepEqual(idsOf(rows),['z','b','c','a','d','e'])
  assert.deepEqual([...ids],['e','a','b'])
  for (const [i,index] of [1,3,5,0,2,4].entries()) assert.equal(sorted[i],rows[index])
})

test('空库和空收藏可清理、排序和往返',()=>{
  const empty = parseSnippetFavorites('[]')
  assert.equal(serializeSnippetFavorites(empty),'[]')
  assert.deepEqual(pruneSnippetFavorites(empty,[]),empty)
  assert.deepEqual(pruneSnippetFavorites(new Set(['old']),[]),empty)
  assert.deepEqual(favoritesFirst([],empty),[])
  assert.deepEqual(favoritesFirst([],new Set(['old'])),[])
})

test('无收藏、全收藏、仅有失效 ID 时都保持原序',()=>{
  const rows = list('b','a','c')
  for (const ids of [[],['a','c','b'],['missing']]) {
    assert.deepEqual(favoritesFirst(rows,new Set(ids)),rows)
  }
})

test('只对搜索命中项排序，零匹配和部分匹配均不清除隐藏收藏',()=>{
  const rows = list('a','b','c','d')
  const ids = pruneSnippetFavorites(new Set(['d','b','gone']),rows)
  assert.deepEqual(idsOf(favoritesFirst(rows.slice(0,3),ids)),['b','a','c'])
  assert.deepEqual(favoritesFirst([],ids),[])
  assert.equal(ids.size,2)
  assert.deepEqual(idsOf(favoritesFirst(rows,ids)),['b','d','a','c'])
})

test('删除只清理失效 ID，保留其他收藏及其序列化顺序，重复清理结果一致',()=>{
  const ids = new Set(['c','gone','b','a'])
  const rows = list('a','c','d')
  const kept = pruneSnippetFavorites(ids,rows)
  assert.equal(serializeSnippetFavorites(kept),'["c","a"]')
  assert.deepEqual(pruneSnippetFavorites(kept,rows),kept)
  assert.deepEqual([...ids],['c','gone','b','a'])
})

test('同名片段按 ID 独立收藏，编辑改名仍保留，删除后同名导入不继承',()=>{
  const rows = [{id:'x',name:'同名'},{id:'y',name:'同名'}]
  const ids = toggleSnippetFavorite(new Set(),'y')
  assert.deepEqual(idsOf(favoritesFirst(rows,ids)),['y','x'])
  const edited = [{id:'y',name:'新名称'},rows[0]]
  assert.deepEqual(pruneSnippetFavorites(ids,edited),ids)
  const imported = [{id:'new',name:'新名称'},rows[0]]
  assert.equal(pruneSnippetFavorites(ids,imported).size,0)
  const appended = [{id:'new',name:'另一条'},...edited]
  assert.deepEqual(pruneSnippetFavorites(ids,appended),ids)
})

test('清理、排序与本地序列化只依赖 ID',()=>{
  const rows = ['a','b'].map(id=>({
    id,
    get name() { throw Error('不应读取名称') },
    get description() { throw Error('不应读取说明') },
    get command() { throw Error('不应读取命令') },
    get updatedAt() { throw Error('不应读取时间') },
  }))
  const ids = pruneSnippetFavorites(parseSnippetFavorites('["b","old"]'),rows)
  assert.deepEqual(idsOf(favoritesFirst(rows,ids)),['b','a'])
  assert.equal(serializeSnippetFavorites(ids),'["b"]')
})

test('21,000 条合成记录的交错收藏全部保留，排序无丢失或重复',()=>{
  const rows = Array.from({length:21_000},(_,index)=>({id:String(index)}))
  const selected = rows.filter((_,index)=>index%2===1)
  const ids = new Set(['old',...idsOf(selected).reverse()])
  const kept = pruneSnippetFavorites(ids,rows)
  assert.equal(kept.size,10_500)
  assert.deepEqual(parseSnippetFavorites(serializeSnippetFavorites(kept)),kept)
  assert.deepEqual(idsOf(favoritesFirst(rows,kept)),idsOf([...selected,...rows.filter((_,index)=>index%2===0)]))
})
