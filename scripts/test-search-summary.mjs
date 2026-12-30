import test from 'node:test'
import assert from 'node:assert/strict'
import {matchOrdinal, searchSummary} from '../src/searchSummary.ts'
import {findMatches, stepMatch, visibleMatches} from '../src/findMatches.ts'

test('no matches have no first or last line and no current ordinal',()=>{
  assert.deepEqual(searchSummary([],80),{total:0,lineCount:0,firstLine:null,lastLine:null})
  assert.equal(matchOrdinal(0,0),0)
  assert.equal(matchOrdinal(42,0),0)
})

test('a single match in cell zero is on line one',()=>{
  assert.deepEqual(searchSummary([0],80),{total:1,lineCount:1,firstLine:1,lastLine:1})
  assert.equal(matchOrdinal(0,1),1)
})

test('all starts on the same row count once without changing the offsets',()=>{
  const starts=Object.freeze([160,162,179,239])
  assert.deepEqual(searchSummary(starts,80),{total:4,lineCount:1,firstLine:3,lastLine:3})
})

test('sparse rows count once each and exclude intervening rows',()=>{
  assert.deepEqual(searchSummary([12,13,19,20,99,100,101],10),
    {total:7,lineCount:4,firstLine:2,lastLine:11})
})

test('the last column and next row start use the supplied buffer width',()=>{
  assert.deepEqual(searchSummary([79,80],80),{total:2,lineCount:2,firstLine:1,lastLine:2})
  assert.deepEqual(searchSummary([79,80],81),{total:2,lineCount:1,firstLine:1,lastLine:1})
  assert.deepEqual(searchSummary([79,80],1),{total:2,lineCount:2,firstLine:80,lastLine:81})
})

test('deep scrollback uses absolute buffer lines, including the visible screen',()=>{
  const starts=[24*120+119,49999*120,50020*120+1]
  assert.deepEqual(searchSummary(starts,120),{total:3,lineCount:3,firstLine:25,lastLine:50021})
})

test('a zero-based selection becomes a one-based ordinal clamped at both ends',()=>{
  assert.deepEqual([-7,0,1,2,3,99].map(i=>matchOrdinal(i,3)),[1,1,2,3,3,3])
  assert.equal(matchOrdinal(99,1),1)
})

test('forward and backward steps wrap from the displayed endpoints',()=>{
  const last=matchOrdinal(9,3)-1
  const first=stepMatch(last,1,3)
  assert.equal(matchOrdinal(first,3),1)
  assert.equal(matchOrdinal(stepMatch(first,-1,3),3),3)
})

// Run the same read-only search over a real xterm buffer with synthetic output.
globalThis.self=globalThis
const {default:{Terminal}}=await import('@xterm/xterm')

function buffer(t,options={}) {
  const term=new Terminal({cols:12,rows:4,...options})
  t.after(()=>term.dispose())
  return term
}
const write=(term,text)=>new Promise(done=>term.write(text,done))
function summary(term,query,sensitive=false) {
  const {starts,cols}=findMatches(term,query,sensitive)
  return searchSummary(starts,cols)
}

test('a soft-wrapped match highlights two rows but counts only its start',async t=>{
  const term=buffer(t,{cols:6})
  await write(term,'1234abcd')
  const matches=findMatches(term,'4abc',true)
  assert.equal(visibleMatches(matches,0,term.rows).length,2)
  assert.deepEqual(summary(term,'4abc'),{total:1,lineCount:1,firstLine:1,lastLine:1})
  assert.deepEqual(summary(term,'cd'),{total:1,lineCount:1,firstLine:2,lastLine:2})
})

test('wide characters wrapping past a padding cell start on the next row',async t=>{
  const term=buffer(t,{cols:6})
  await write(term,'abcde中文中')
  assert.deepEqual(summary(term,'中'),{total:2,lineCount:1,firstLine:2,lastLine:2})
  assert.deepEqual(summary(term,'e中文'),{total:1,lineCount:1,firstLine:1,lastLine:1})
})

test('changing case sensitivity, replacing and clearing the query refresh all counts',async t=>{
  const term=buffer(t)
  await write(term,'Hit hit\r\nother\r\nhit\r\nHIT')
  assert.deepEqual(summary(term,'hit'),{total:4,lineCount:3,firstLine:1,lastLine:4})
  assert.deepEqual(summary(term,'hit',true),{total:2,lineCount:2,firstLine:1,lastLine:3})
  assert.deepEqual(summary(term,'other'),{total:1,lineCount:1,firstLine:2,lastLine:2})
  for (const query of ['absent','']) {
    assert.deepEqual(summary(term,query),{total:0,lineCount:0,firstLine:null,lastLine:null})
  }
})

test('appending and trimming output recomputes lines and clamps the old index',async t=>{
  const term=buffer(t,{rows:3,scrollback:2})
  await write(term,'a a\r\nb\r\na')
  assert.deepEqual(summary(term,'a'),{total:3,lineCount:2,firstLine:1,lastLine:3})
  await write(term,'\r\nb\r\na')
  const before=summary(term,'a')
  assert.deepEqual(before,{total:4,lineCount:3,firstLine:1,lastLine:5})
  assert.equal(matchOrdinal(2,before.total),3)
  await write(term,'\r\nc')
  const after=summary(term,'a')
  assert.deepEqual(after,{total:2,lineCount:2,firstLine:2,lastLine:4})
  assert.equal(matchOrdinal(before.total-1,after.total),2)
})

test('a resize reflows the lines without changing the number of matches',async t=>{
  const term=buffer(t)
  await write(term,'ab....ab\r\nend')
  assert.deepEqual(summary(term,'ab'),{total:2,lineCount:1,firstLine:1,lastLine:1})
  term.resize(6,4)
  assert.deepEqual(summary(term,'ab'),{total:2,lineCount:2,firstLine:1,lastLine:2})
})
