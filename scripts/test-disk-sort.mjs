import assert from 'node:assert/strict'
import test from 'node:test'
import { diskCsv, diskTotals } from '../src/diskExport.ts'
import { defaultSort, diskList, formatCapacity } from '../src/diskList.ts'
import { nextDiskSort, sortDisks } from '../src/diskSort.ts'

const rows = Object.freeze([
  {source:'/dev/pool',mountPoint:'/z',totalKib:100,usedKib:90,availableKib:10,usePercent:90},
  {source:'/dev/pool',mountPoint:'/A',totalKib:1000,usedKib:90,availableKib:10,usePercent:90},
  {source:'tmpfs',mountPoint:'/a',totalKib:100,usedKib:0,availableKib:100,usePercent:0},
  {source:'overlay',mountPoint:'/',totalKib:8,usedKib:8,availableKib:0,usePercent:100},
  {source:'demo',mountPoint:'/vol2',totalKib:20,usedKib:10,availableKib:10,usePercent:50},
  {source:'tmpfs',mountPoint:'/vol10',totalKib:200,usedKib:100,availableKib:100,usePercent:50},
].map(Object.freeze))

const orders = {
  usePercent:[
    ['/a','/vol10','/vol2','/A','/z','/'],
    ['/','/A','/z','/vol10','/vol2','/a'],
  ],
  totalKib:[
    ['/','/vol2','/a','/z','/vol10','/A'],
    ['/A','/vol10','/a','/z','/vol2','/'],
  ],
  availableKib:[
    ['/','/A','/vol2','/z','/a','/vol10'],
    ['/a','/vol10','/A','/vol2','/z','/'],
  ],
  mountPoint:[
    ['/','/A','/a','/vol10','/vol2','/z'],
    ['/z','/vol2','/vol10','/a','/A','/'],
  ],
}
const columns = Object.keys(orders)
const sorts = columns.flatMap(column=>[false,true].map(descending=>({column,descending})))
const mounts = list=>list.map(row=>row.mountPoint)

test('初始沿用使用率降序，切换到其他键为升序，重复点击仅反转当前键',()=>{
  assert.deepEqual(defaultSort,{column:'usePercent',descending:true})
  const first = {usePercent:true,totalKib:false,availableKib:false,mountPoint:false}
  for (const current of sorts) {
    assert.deepEqual(nextDiskSort(current,current.column),{...current,descending:!current.descending})
    for (const column of columns.filter(key=>key!==current.column)) {
      assert.deepEqual(nextDiskSort(current,column),{column,descending:first[column]})
    }
  }
})

for (const column of columns) {
  test(column+' 双向排序只反转主键，同值按原始挂载点升序，不修改输入',()=>{
    for (const input of [rows,rows.toReversed()]) {
      for (const descending of [false,true]) {
        const result = sortDisks(input,{column,descending})
        assert.notEqual(result,input)
        assert.deepEqual(mounts(result),orders[column][Number(descending)])
      }
    }
  })
}

test('已有两键与 diskList 顺序一致，保留块不改变 df 使用率，0% 和零可用都有效',()=>{
  for (const sort of sorts.filter(s=>s.column==='usePercent' || s.column==='availableKib')) {
    assert.deepEqual(sortDisks(rows,sort),diskList(rows,'',sort).matches)
  }
})

test('总容量与可用空间比较原始 KiB，显示相同的相邻安全整数仍可区分',()=>{
  const pair = [Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER-1].map((kib,i)=>({
    ...rows[2],mountPoint:i ? '/z' : '/a',totalKib:kib,availableKib:kib,
  }))
  assert.equal(formatCapacity(pair[0].totalKib),formatCapacity(pair[1].totalKib))
  for (const column of ['totalKib','availableKib']) {
    assert.deepEqual(sortDisks(pair,{column,descending:false}),pair.toReversed())
    assert.deepEqual(sortDisks(pair,{column,descending:true}),pair)
  }
})

test('主键和挂载点完全相同时保留输入顺序，不按来源重排或合并',()=>{
  const duplicates = ['z','a','x'].map(source=>({...rows[0],source}))
  for (const sort of sorts) assert.deepEqual(sortDisks(duplicates,sort),duplicates)
})

const invalid = [-1,NaN,Infinity,-Infinity,0.5,Number.MAX_SAFE_INTEGER+1,null,undefined,'10']
function checkTail(field,values,variants) {
  const tail = values.map((value,i)=>({...rows[0],mountPoint:'/0'+i,[field]:value}))
  const input = [...tail.toReversed(),...rows]
  for (const sort of variants) {
    const result = sortDisks(input,sort)
    assert.deepEqual(result.slice(0,rows.length),sortDisks(rows,sort))
    assert.deepEqual(result.slice(rows.length),tail)
  }
}

test('零总容量和非法总容量在四键的两个方向均排最后，末尾组固定按挂载点升序',()=>{
  checkTail('totalKib',[0,...invalid],sorts)
})

test('无效使用率、无效或超过总容量的可用空间在对应排序下始终排最后',()=>{
  for (const field of ['usePercent','availableKib']) {
    checkTail(field,[101,...invalid],sorts.filter(s=>s.column===field))
  }
})

test('空快照、零匹配和单行支持全部方向，不产生额外行',()=>{
  const empty = diskList(rows,'missing',defaultSort)
  assert.deepEqual(empty.counts,{all:6,high:3})
  for (const sort of sorts) {
    assert.deepEqual(sortDisks([],sort),[])
    assert.deepEqual(sortDisks(empty.matches,sort),[])
    assert.deepEqual(sortDisks([rows[0]],sort),[rows[0]])
  }
})

test('来源和挂载点筛选后八种顺序均与六列 CSV 一致，同源逐行累计完整快照',()=>{
  for (const [query,expected] of [['  PoOl ',['/A','/z']],['/a',['/A','/a']],['',mounts(rows)]]) {
    const {counts,matches} = diskList(rows,query,defaultSort)
    Object.freeze(matches)
    for (const sort of sorts) {
      const sorted = sortDisks(matches,sort)
      const order = orders[sort.column][Number(sort.descending)].filter(path=>expected.includes(path))
      assert.deepEqual(mounts(sorted),order)
      const lines = order.map(path=>{
        const r = rows.find(row=>row.mountPoint===path)
        return [r.source,path,r.totalKib,r.usedKib,r.availableKib,r.usePercent+'%'].join(',')
      })
      assert.equal(diskCsv(sorted),['来源,挂载点,总容量 KiB,已用 KiB,可用 KiB,使用率',...lines,''].join('\r\n'))
    }
    assert.deepEqual(counts,{all:6,high:3})
    assert.deepEqual(diskTotals(rows),{totalKib:1428n,availableKib:230n})
  }
})

test('2,048 个不同挂载点在八种顺序下不丢行，逆序输入不影响结果',()=>{
  const snapshot = Array.from({length:2048},(_,i)=>({...rows[i%rows.length],mountPoint:'/data/'+i}))
  for (const sort of sorts) {
    const result = sortDisks(snapshot,sort)
    assert.equal(result.length,snapshot.length)
    assert.deepEqual(new Set(mounts(result)),new Set(mounts(snapshot)))
    assert.deepEqual(sortDisks(snapshot.toReversed(),sort),result)
  }
})
