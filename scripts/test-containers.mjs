import test from 'node:test'
import assert from 'node:assert/strict'
import {containerList} from '../src/containerList.ts'

const rows = [
  ['a10000000001','alpha','demo.invalid/pack:2','exited','stopped'],
  ['b20000000002','Tide','demo.invalid/shore:1','running','running'],
  ['c30000000003','route','demo.invalid/pack:1','paused','other'],
  ['d40000000004','cache','demo.invalid/reef:7','running','running'],
  ['e50000000005','bake','demo.invalid/pack:1','restarting','other'],
].map(([id,name,image,state,group])=>({id,name,image,state,group,
  status:'Up 2 hours',createdAt:'2026-12-28 15:00:00 +0000 UTC',ports:'8080/tcp'}))
const totals = {all:5,running:2,stopped:1,other:2}

test('running first then case-insensitive name, without mutating a snapshot',()=>{
  const original = structuredClone(rows)
  const expected = [rows[3],rows[1],rows[0],rows[4],rows[2]]
  assert.deepEqual(containerList(rows,'','all'),{counts:totals,matches:expected})
  assert.deepEqual(containerList(rows.toReversed(),'','all').matches,expected)
  assert.deepEqual(rows,original)
})

test('short IDs break case-insensitive name ties across refreshes',()=>{
  const upper = {...rows[1],name:'TIDE',id:'0123456789ab'}
  const tied = [rows[1],upper]
  for (const snapshot of [tied,tied.toReversed()]) {
    assert.deepEqual(containerList(snapshot,'tide','running').matches,[upper,rows[1]])
  }
})

test('literal substring search uses only name, image and ID',()=>{
  for (const [q,expected] of [['  tIDe ',[1]],['INVAlid/pack:1',[4,2]],['D40000',[3]],[' .* ',[]],
    ['2026',[]],['8080',[]],['hours',[]],['running',[]],['paused',[]],['   ',[3,1,0,4,2]]]) {
    assert.deepEqual(containerList(rows,q,'all').matches,expected.map(i=>rows[i]),q)
  }
})

test('search intersects each status filter without reducing overall counts',()=>{
  for (const [group,n] of Object.entries(totals)) {
    const {counts,matches} = containerList(rows,'',group)
    assert.equal(matches.length,n)
    assert.ok(matches.every(row=>group==='all' || row.group===group))
    assert.deepEqual(counts,totals)
  }
  assert.deepEqual(containerList(rows,'pack','stopped'),{counts:totals,matches:[rows[0]]})
  assert.deepEqual(containerList(rows,'pack','running'),{counts:totals,matches:[]})
})

test('an empty successful snapshot contains zero in all groups',()=>{
  assert.deepEqual(containerList([],'anything','other'),{
    counts:{all:0,running:0,stopped:0,other:0},matches:[],
  })
})
