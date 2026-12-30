import test from 'node:test'
import assert from 'node:assert/strict'
import {defaultSort,diskList,formatCapacity,nextSort} from '../src/diskList.ts'

const rows = [
  {source:'tmpfs',mountPoint:'/run',totalKib:100,usedKib:0,availableKib:100,usePercent:0},
  {source:'/dev/mapper/DATA-01',mountPoint:'/srv/资料',totalKib:1000,usedKib:900,availableKib:100,usePercent:90},
  {source:'overlay',mountPoint:'/',totalKib:100,usedKib:89,availableKib:11,usePercent:89},
  {source:'tmpfs',mountPoint:'/tmp',totalKib:10,usedKib:9,availableKib:1,usePercent:90},
  {source:'/dev/demo',mountPoint:'/var/log',totalKib:20,usedKib:20,availableKib:0,usePercent:100},
]
const pick = (...ids)=>ids.map(i=>rows[i])
const counts = {all:5,high:3}
const available = nextSort(defaultSort,'availableKib')

test('usage starts descending, breaking ties by mount point without mutating the snapshot',()=>{
  const before = structuredClone(rows)
  for (const snapshot of [rows,rows.toReversed()]) {
    assert.deepEqual(diskList(snapshot,'',defaultSort),{counts,matches:pick(4,1,3,2,0)})
  }
  assert.deepEqual(rows,before)
})

test('available starts ascending and both directions reverse independently of mount ties',()=>{
  assert.deepEqual(diskList(rows,'',available).matches,pick(4,3,2,0,1))
  assert.deepEqual(diskList(rows,'',nextSort(available,'availableKib')).matches,pick(0,1,2,3,4))
  assert.deepEqual(diskList(rows,'',nextSort(defaultSort,'usePercent')).matches,pick(0,2,1,3,4))
  assert.deepEqual(nextSort(available,'usePercent'),defaultSort)
})

test('sorting compares exact KiB even when rounded capacities look identical',()=>{
  const pair = [1048577,1048576].map((availableKib,i)=>({...rows[i],availableKib}))
  assert.equal(formatCapacity(pair[0].availableKib),formatCapacity(pair[1].availableKib))
  assert.deepEqual(diskList(pair,'',available).matches,pair.toReversed())
})

test('local search matches literal source or mount text, keeping full counts including 90%',()=>{
  for (const [query,ids] of [['  TMPFS ',[3,0]],['/VAR',[4]],['资料',[1]],['data-01',[1]],
    ['.*',[]],['89',[]],['GiB',[]],['  ',[4,1,3,2,0]]]) {
    assert.deepEqual(diskList(rows,query,defaultSort),{counts,matches:pick(...ids)},query)
  }
})

test('empty initial state and refreshed rows have independent counts',()=>{
  assert.deepEqual(diskList([],'old',defaultSort),{counts:{all:0,high:0},matches:[]})
  assert.deepEqual(diskList(pick(0,2),'old',defaultSort),{counts:{all:2,high:0},matches:[]})
})

test('displays binary units from zero through the JavaScript safe range',()=>{
  for (const [kib,label] of [[0,'0 KiB'],[1023,'1023 KiB'],[1024,'1 MiB'],[1536,'1.5 MiB'],
    [1024**2,'1 GiB'],[1024**3,'1 TiB'],[1024**4,'1 PiB'],[Number.MAX_SAFE_INTEGER,'8 EiB']]) {
    assert.equal(formatCapacity(kib),label)
  }
})
