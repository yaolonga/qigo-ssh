import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { diskCsv, diskTotals, formatDiskTotal } from '../src/diskExport.ts'
import { defaultSort } from '../src/diskList.ts'
import { sortDisks } from '../src/diskSort.ts'

// Node's type stripping needs explicit extensions for the two Vite imports.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(['./diskFilter','./diskList'].includes(id)?id+'.ts':id,ctx) }"
))
const { diskGroup, diskGroups, filterGroupedDisks, summarizeDiskGroups } = await import('../src/diskGroup.ts')
const { diskFilters, filterDisks } = await import('../src/diskFilter.ts')

const header = '来源,挂载点,总容量 KiB,已用 KiB,可用 KiB,使用率\r\n'
const mounts = rows=>rows.map(r=>r.mountPoint)
function row(mountPoint,usePercent,source='/dev/Pool',scale=1) {
  return Object.freeze({mountPoint,source,usePercent,totalKib:100*scale,
    usedKib:usePercent*scale,availableKib:(100-usePercent)*scale})
}
const snapshot = Object.freeze([
  row('/',42,'overlay'),row('/home/a',90),row('/data/z',90),row('/srv/a',90,'/dev/Pool',2),
  row('/var/log',100,'/dev/Pool',3),row('/data/b',89),row('/mnt/c',98,'tmpfs'),
  row('/run',0,'tmpfs'),row('/misc',70),row('/root',69),
])
const counts = {all:10,high:5,medium:2,low:3,unknown:0}

test('系统根只认单个斜杠，其他路径不按来源或下层目录猜测',()=>{
  assert.equal(diskGroup('/'),'root')
  for (const path of ['/boot','/usr/home','/etc/data','/资料','/Home','/DATA','/Run','/constructor','/__proto__']) {
    assert.equal(diskGroup(path),'other',path)
  }
  assert.deepEqual(mounts(filterGroupedDisks(snapshot,'tmpfs','all','data').matches),['/mnt/c'])
  assert.deepEqual(mounts(filterGroupedDisks(snapshot,'tmpfs','all','runtime').matches),['/run'])
})

for (const [key,names] of [
  ['home',['home','root']],
  ['data',['data','srv','var','opt','mnt','media']],
  ['runtime',['tmp','run','dev','proc','sys']],
]) {
  test(diskGroups[key]+' 按完整首段分类，允许末尾斜杠、隐藏目录和非 ASCII 子路径',()=>{
    for (const name of names) {
      for (const suffix of ['','/','/.cache/资料','/tmp/home/data/']) {
        assert.equal(diskGroup('/'+name+suffix),key,name+suffix)
      }
      for (const suffix of ['2','-backup','s/a','.old','%2Fchild']) {
        assert.equal(diskGroup('/'+name+suffix),'other',name+suffix)
      }
    }
  })
}

test('异常挂载点归其他，不修剪空白、不折叠斜杠或解析点段',()=>{
  for (const mount of [null,undefined,false,0,{},['/'],Symbol(),'','home','./data','C:\\tmp',' /','/home ',
    '/home/a b','/var/\tlog','/dev/\0','/tmp/\u202eabc','//','//home','/home//a','/run/.','/tmp/../data','/home/a/..']) {
    assert.equal(diskGroup(mount),'other')
  }
  const missing = row(null,70)
  const invalid = Object.freeze([missing,row('/home/../data',90)])
  assert.deepEqual(summarizeDiskGroups(invalid).other,{count:2,totalKib:200n})
  assert.deepEqual(mounts(filterGroupedDisks(invalid,'POOL','medium','other').matches),[''])
  assert.deepEqual(filterGroupedDisks(invalid,'home','high','home').matches,[])
  assert.equal(missing.mountPoint,null)
})

test('逐行汇总原始总容量，同源不同挂载点分别计入，五类之和与完整快照相等',()=>{
  const summary = summarizeDiskGroups(snapshot)
  assert.deepEqual(summary,{
    root:{count:1,totalKib:100n},home:{count:2,totalKib:200n},data:{count:5,totalKib:800n},
    runtime:{count:1,totalKib:100n},other:{count:1,totalKib:100n},
  })
  assert.equal(Object.values(summary).reduce((n,g)=>n+g.count,0),snapshot.length)
  assert.equal(Object.values(summary).reduce((n,g)=>n+g.totalKib,0n),diskTotals(snapshot).totalKib)
  for (const group of Object.keys(diskGroups)) {
    const {matches} = filterGroupedDisks(snapshot,'','all',group)
    assert.deepEqual(summary[group],{count:matches.length,totalKib:diskTotals(matches).totalKib})
  }
})

test('每行先转 BigInt 再求和，相邻大整数的低位不会因显示舍入而丢失',()=>{
  const max = Number.MAX_SAFE_INTEGER
  const rows = [max,max-1].map((totalKib,i)=>({...row('/srv/'+i,100),totalKib,usedKib:totalKib}))
  assert.deepEqual(summarizeDiskGroups(rows).data,{count:2,totalKib:18014398509481981n})
  assert.equal(formatDiskTotal(BigInt(max)),formatDiskTotal(BigInt(max-1)))
  assert.deepEqual(mounts(sortDisks(filterGroupedDisks(rows,'','high','data').matches,
    {column:'totalKib',descending:false})),['/srv/1','/srv/0'])
})

test('全部分类保留现有搜索、分级与原行顺序，未知使用率也只归入一个挂载分类',()=>{
  const unknown = Object.freeze({...row('/srv/资料',90),usePercent:'90'})
  const rows = [...snapshot,unknown]
  for (const query of ['','  PoOl ','/DATA','资料','未命中']) {
    for (const usage of Object.keys(diskFilters)) {
      assert.deepEqual(filterGroupedDisks(rows,query,usage,'all'),filterDisks(rows,query,usage))
    }
  }
  const result = filterGroupedDisks(rows,'资料','unknown','data')
  assert.deepEqual(result.counts,{...counts,all:11,unknown:1})
  assert.equal(result.matches.length,1)
  assert.equal(result.matches[0],unknown)
})

test('关键词、使用率和分类逐行取交集，档位数始终来自完整快照',()=>{
  for (const [query,usage,group,expected] of [
    [' pOoL\t','high','data',['/data/z','/srv/a','/var/log']],['/DATA','medium','data',['/data/b']],
    ['PoOl','low','home',['/root']],['   ','medium','other',['/misc']],['overlay','low','root',['/']],
    ['Pool','high','runtime',[]],['数据与服务','all','data',[]],['Pool/data','all','data',[]],['.*','all','data',[]],
  ]) {
    const result = filterGroupedDisks(snapshot,query,usage,group)
    assert.deepEqual(result.counts,counts)
    assert.deepEqual(mounts(result.matches),expected,query)
    for (const match of result.matches) assert.ok(snapshot.includes(match))
  }
})

test('保留块不改变容量合计和 df 分级，CSV 仍为原始六列并转义特殊来源',()=>{
  const reserved = {...row('/var/tmp',90,'=demo,"a"'),totalKib:300,usedKib:179,availableKib:21}
  const rows = [reserved,row('/tmp',90)]
  const {matches} = filterGroupedDisks(rows,'DEMO','high','data')
  assert.deepEqual(summarizeDiskGroups(rows).data,{count:1,totalKib:300n})
  assert.equal(diskCsv(matches),header+"\"'=demo,\"\"a\"\"\",/var/tmp,300,179,21,90%\r\n")
})

for (const [column,asc,desc] of [
  ['usePercent',['/data/z','/srv/a','/var/log'],['/var/log','/data/z','/srv/a']],
  ['totalKib',['/data/z','/srv/a','/var/log'],['/var/log','/srv/a','/data/z']],
  ['availableKib',['/var/log','/data/z','/srv/a'],['/srv/a','/data/z','/var/log']],
  ['mountPoint',['/data/z','/srv/a','/var/log'],['/var/log','/srv/a','/data/z']],
]) {
  test(column+' 双向排序与六列 CSV 共享全部匹配行，隐藏行仍计入汇总',()=>{
    const {matches} = filterGroupedDisks(snapshot,'pool','high','data')
    Object.freeze(matches)
    for (const descending of [false,true]) {
      const sorted = sortDisks(matches,{column,descending})
      const paths = descending ? desc : asc
      assert.deepEqual(mounts(sorted),paths)
      assert.equal(diskCsv(sorted),header+paths.map(path=>{
        const r = snapshot.find(r=>r.mountPoint===path)
        return [r.source,path,r.totalKib,r.usedKib,r.availableKib,r.usePercent+'%'].join(',')+'\r\n'
      }).join(''))
      assert.deepEqual(summarizeDiskGroups(snapshot).data,{count:5,totalKib:800n})
    }
  })
}

test('空快照保留五类零值，所有分类与使用率组合都没有明细行',()=>{
  const empty = summarizeDiskGroups([])
  assert.deepEqual(Object.keys(empty),Object.keys(diskGroups))
  for (const value of Object.values(empty)) assert.deepEqual(value,{count:0,totalKib:0n})
  for (const group of ['all',...Object.keys(diskGroups)]) {
    for (const usage of Object.keys(diskFilters)) {
      const result = filterGroupedDisks([],'',usage,group)
      assert.deepEqual(result,{counts:{all:0,high:0,medium:0,low:0,unknown:0},matches:[]})
      assert.equal(diskCsv(sortDisks(result.matches,defaultSort)),header)
    }
  }
})

test('零匹配不影响清除恢复，刷新后同一组条件只匹配新快照',()=>{
  const updated = [row('/run/worker',100)]
  assert.deepEqual(filterGroupedDisks(snapshot,'pool','high','runtime'),{counts,matches:[]})
  assert.deepEqual(filterGroupedDisks(snapshot,'','all','all'),{counts,matches:snapshot})
  assert.deepEqual(filterGroupedDisks(updated,'pool','high','runtime').matches,updated)
  assert.deepEqual(summarizeDiskGroups(updated).data,{count:0,totalKib:0n})
})

test('2,048 个挂载点、4,096 字节路径和 ZiB 级容量均不截断',()=>{
  const long = '/run/'+'a'.repeat(4091)
  const max = Number.MAX_SAFE_INTEGER
  const rows = Array.from({length:2048},(_,i)=>({...row(i?'/run/'+i:long,100),totalKib:max,usedKib:max}))
  const {runtime} = summarizeDiskGroups(rows)
  assert.deepEqual(runtime,{count:2048,totalKib:2048n*BigInt(max)})
  assert.equal(formatDiskTotal(runtime.totalKib),'16 ZiB')
  assert.deepEqual(filterGroupedDisks(rows,long,'high','runtime').matches,[rows[0]])
  assert.equal(diskCsv(filterGroupedDisks(rows,'pool','high','runtime').matches).split('\r\n').length,2050)
})
