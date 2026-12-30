import test from 'node:test'
import assert from 'node:assert/strict'
import {findMatches, stepMatch, visibleMatches} from '../src/findMatches.ts'

globalThis.self=globalThis
const {default:{Terminal}}=await import('@xterm/xterm')

async function buffer(t,text,cols=40) {
  const term=new Terminal({cols,rows:4,scrollback:1000})
  t.after(()=>term.dispose())
  await new Promise(done=>term.write(text,done))
  return term
}

test('literal, non-overlapping, case-sensitive and empty matches',async t=>{
  const term=await buffer(t,'[a.] [A.] [a.] aaa')
  assert.deepEqual(findMatches(term,'[a.]',false).starts,[0,5,10])
  assert.deepEqual(findMatches(term,'[a.]',true).starts,[0,10])
  assert.deepEqual(findMatches(term,'aa',false).starts,[15])
  assert.deepEqual(findMatches(term,'',false).starts,[])
  assert.deepEqual(findMatches(term,'不存在',false).starts,[])
})

test('forward and reverse wrap, singleton and empty',()=>{
  assert.equal(stepMatch(2,1,3),0)
  assert.equal(stepMatch(0,-1,3),2)
  assert.equal(stepMatch(1,-1,3),0)
  assert.equal(stepMatch(0,1,1),0)
  assert.equal(stepMatch(0,-1,0),0)
})

test('wide and combined glyphs use terminal columns, not JS string offsets',async t=>{
  const term=await buffer(t,'中e\u0301文abc中文')
  assert.deepEqual(findMatches(term,'文',true).starts,[3,10])
  assert.deepEqual(findMatches(term,'abc中文',false),{starts:[5],ends:[12],cols:40})
  assert.deepEqual(findMatches(term,'e\u0301',false).ends,[3])
})

test('soft wrap splits highlights, hard newline separates matches',async t=>{
  const term=await buffer(t,'1234abcd\r\n12\r\n34',6)
  const matches=findMatches(term,'4abc',true)
  assert.deepEqual(visibleMatches(matches,0,2),[{i:0,x:3,y:0,width:3},{i:0,x:0,y:1,width:1}])
  assert.deepEqual(visibleMatches(matches,1,1),[{i:0,x:0,y:0,width:1}])
  assert.deepEqual(findMatches(term,'1234',true).starts,[0])
})

test('wide glyph wrapping at the last column does not insert a searchable blank',async t=>{
  const term=await buffer(t,'abcde中文',6)
  assert.deepEqual(findMatches(term,'e中文',true).starts,[4])
  assert.deepEqual(findMatches(term,'中文',true),{starts:[6],ends:[10],cols:6})
})

test('search includes retained scrollback and excludes trimmed rows',async t=>{
  const term=await buffer(t,'expired\r\n'+'row\r\n'.repeat(6)+'retained\r\n'+'more\r\n'.repeat(999))
  assert.equal(findMatches(term,'expired',false).starts.length,0)
  assert.equal(findMatches(term,'retained',false).starts.length,1)
  assert.equal(findMatches(term,'more',false).starts.length,999)
})
