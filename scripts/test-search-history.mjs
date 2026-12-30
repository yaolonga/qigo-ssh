import test from 'node:test'
import assert from 'node:assert/strict'
import {editSearch, historyDirection, navigateHistory, recordSearch} from '../src/searchHistory.ts'
import {findMatches, stepMatch} from '../src/findMatches.ts'
import {searchSummary} from '../src/searchSummary.ts'

const save = (entries,query)=>recordSearch({entries,query}).entries
const older = state=>navigateHistory(state,'older')
const newer = state=>navigateHistory(state,'newer')

test('空串和全空白不入历史，当前搜索原文仍可用',()=>{
  const entries = Object.freeze(['one'])
  for (const query of ['',' ','\t\r\n','\u00a0\u3000',' '.repeat(300)+'tail']) {
    assert.deepEqual(recordSearch({entries,query}),{entries:['one'],query})
  }
})

test('按字面原文区分大小写、首尾空格、标点和不同 Unicode 序列',()=>{
  const queries = ['Hit','hit',' hit','hit ',' hit ','[hit].*','é','e\u0301']
  assert.deepEqual(queries.reduce(save,[]),queries.toReversed())
})

test('新词前插，复用中间或首个词只保留一项，不修改传入数组',()=>{
  const entries = Object.freeze(['three','two','one'])
  const moved = save(entries,'two')
  assert.deepEqual(moved,['two','three','one'])
  assert.deepEqual(save(moved,'two'),moved)
  assert.deepEqual(save(moved,'four'),['four','two','three','one'])
  assert.deepEqual(entries,['three','two','one'])
})

test('20 条满额时先去重，新增第 21 条才淘汰最旧项',()=>{
  const queries = Array.from({length:20},(_,i)=>String(i))
  const full = queries.reduce(save,[])
  assert.deepEqual(full,queries.toReversed())
  const promoted = save(full,'0')
  assert.deepEqual(promoted,['0',...full.slice(0,19)])
  assert.deepEqual(save(promoted,'20'),['20',...promoted.slice(0,19)])
})

test('持续插入仅保留最近 20 条，历史互相隔离',()=>{
  const queries = Array.from({length:100},(_,i)=>'row-'+i)
  const first = queries.reduce(save,[])
  const second = save([],'other')
  assert.deepEqual(first,queries.slice(-20).reverse())
  assert.deepEqual(second,['other'])
})

test('按 256 个 Unicode 码点截断，不拆代理对，不缩短当前查询',()=>{
  for (const prefix of ['a'.repeat(256),'中'.repeat(255)+'🚢','🚢'.repeat(256)]) {
    assert.deepEqual(save([],prefix),[prefix])
    const query = prefix+'x'.repeat(10000)
    assert.deepEqual(recordSearch({entries:[],query}),{entries:[prefix],query})
  }
})

test('先截断再去重，重用相同前缀置顶，边界空格保留',()=>{
  const prefix = 'x'.repeat(255)+' '
  const entries = [prefix+'one','next',prefix+'two'].reduce(save,[])
  assert.deepEqual(entries,[prefix,'next'])
  assert.deepEqual(save(entries,prefix),entries)
})

test('空历史上下均保持输入，未浏览时向下也不改内容',()=>{
  for (const query of ['','draft']) {
    const empty = {entries:[],query}
    assert.deepEqual(older(empty),empty)
    assert.deepEqual(newer(empty),empty)
    const ready = {entries:['last'],query}
    assert.deepEqual(newer(ready),ready)
  }
})

test('上键逐条取旧词，到头停止，下键按相反顺序恢复未提交原文',()=>{
  const entries = Object.freeze(['third','second','first'])
  for (const query of ['',' draft ','\t','🚢'.repeat(300)]) {
    const start = {entries,query}
    const newest = older(start)
    const middle = older(newest)
    const oldest = older(middle)
    assert.deepEqual([newest.query,middle.query,oldest.query],entries)
    assert.deepEqual(older(oldest),oldest)
    assert.deepEqual(newer(oldest),middle)
    assert.deepEqual(newer(middle),newest)
    assert.deepEqual(newer(newest),start)
    assert.deepEqual(oldest.entries,entries)
  }
})

test('输入已经是最新词时跳过重复，单条相同则上下均不动',()=>{
  const single = {entries:['new'],query:'new'}
  assert.deepEqual(older(single),single)
  assert.deepEqual(newer(single),single)
  const start = {entries:['new','old'],query:'new'}
  assert.equal(older(start).query,'old')
  assert.deepEqual(newer(older(start)),start)
})

test('原文等于较旧条目时仍可到达首尾并完整退回',()=>{
  const start = {entries:['A','B','C'],query:'B'}
  const last = older(older(older(start)))
  assert.equal(last.query,'C')
  assert.deepEqual(newer(newer(newer(last))),start)
})

test('浏览不重排，确认才置顶并结束浏览，下一次从新顺序开始',()=>{
  const start = {entries:['A','B','C'],query:'draft'}
  const preview = older(older(start))
  assert.deepEqual(preview.entries,start.entries)
  const confirmed = recordSearch(preview)
  assert.deepEqual(confirmed,{entries:['B','A','C'],query:'B'})
  assert.deepEqual(newer(confirmed),confirmed)
  assert.equal(older(confirmed).query,'A')
})

test('改词后从最新项开始，返回新草稿，旧草稿不被记入',()=>{
  const preview = older(older({entries:['A','B'],query:'draft'}))
  const edited = editSearch(preview,'edited')
  assert.equal(older(edited).query,'A')
  assert.deepEqual(newer(older(edited)),edited)
  assert.deepEqual(recordSearch(edited).entries,['edited','A','B'])
})

test('取消组字时原词未变，保留浏览位置和原草稿',()=>{
  const start = {entries:['new','old'],query:'draft'}
  const preview = older(start)
  const cancelled = editSearch(preview,preview.query)
  assert.deepEqual(newer(cancelled),start)
  assert.equal(older(cancelled).query,'old')
  assert.deepEqual(recordSearch(cancelled),{entries:start.entries,query:'new'})
})

test('仅 Alt 加上下箭头触发历史，排除普通方向、额外修饰键与匹配快捷键',()=>{
  for (let mask=0;mask<16;mask++) {
    const modifiers = {altKey:!!(mask&1),ctrlKey:!!(mask&2),metaKey:!!(mask&4),shiftKey:!!(mask&8)}
    for (const key of ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Enter','Escape','f']) {
      const direction = key==='ArrowUp'?'older':key==='ArrowDown'?'newer':undefined
      assert.equal(historyDirection({...modifiers,key}),mask===1?direction:undefined)
    }
  }
})

test('历史取出的字面词沿用 xterm 开关与行数，匹配回绕独立于历史边界',async t=>{
  globalThis.self = globalThis
  const {default:{Terminal}} = await import('@xterm/xterm')
  const term = new Terminal({cols:32,rows:4,allowProposedApi:false})
  t.after(()=>term.dispose())
  await new Promise(done=>term.write('Hit hit hitX\r\nhit [.]',done))
  const start = {entries:['hit','[.]','absent'],query:''}
  const first = older(start)
  assert.equal(findMatches(term,first.query).starts.length,4)
  const {starts,cols} = findMatches(term,first.query,true,true)
  assert.deepEqual(searchSummary(starts,cols),{total:2,lineCount:2,firstLine:1,lastLine:2})
  assert.equal(stepMatch(0,-1,starts.length),1)
  assert.equal(stepMatch(1,1,starts.length),0)
  const second = older(first)
  assert.deepEqual(findMatches(term,second.query).starts,[36])
  assert.deepEqual(findMatches(term,older(second).query).starts,[])
  assert.deepEqual(newer(second),first)
  assert.deepEqual(newer(first),start)
})
