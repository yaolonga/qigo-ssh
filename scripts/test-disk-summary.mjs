import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { diskCsv, diskTotals, formatDiskTotal } from '../src/diskExport.ts'
import { defaultSort, formatCapacity } from '../src/diskList.ts'
import { sortDisks } from '../src/diskSort.ts'

// Resolve the extensionless Vite imports when Node strips TypeScript directly.
register('data:text/javascript,'+encodeURIComponent(`
  export function resolve(id,ctx,next) {
    return next(['./diskFilter','./diskGroup','./diskList','./diskSort'].includes(id) ? id+'.ts' : id,ctx)
  }
`))
const { matchingDisks, summarizeDisks, validDiskCapacity } = await import('../src/diskSummary.ts')
const { filterGroupedDisks, summarizeDiskGroups } = await import('../src/diskGroup.ts')

const mounts = rows=>rows.map(row=>row.mountPoint)
const header = '来源,挂载点,总容量 KiB,已用 KiB,可用 KiB,使用率\r\n'
function disk(mountPoint,usePercent,fields={}) {
  return Object.freeze({source:'/dev/Pool',mountPoint,totalKib:100,usedKib:usePercent,
    availableKib:100-usePercent,usePercent,...fields})
}
const snapshot = Object.freeze([
  disk('/run',100,{source:'tmpfs'}),disk('/home/a',99),disk('/data/z',90),
  disk('/srv/a',90,{totalKib:200,usedKib:180,availableKib:20}),
  disk('/var/log',98),disk('/data/b',89),disk('/',42,{source:'overlay'}),
])

test('空快照保留所有零值，无排名和 CSV 数据行',()=>{
  const summary = summarizeDisks(Object.freeze([]))
  assert.deepEqual(summary.counts,{all:0,low:0,medium:0,high:0,unknown:0})
  assert.deepEqual(summary.totals,{totalKib:0n,usedKib:0n,availableKib:0n})
  assert.deepEqual(summary.skipped,{totalKib:0,usedKib:0,availableKib:0})
  assert.deepEqual(summary.groups,summarizeDiskGroups([]))
  assert.deepEqual(summary.highestUsage,[])
  assert.deepEqual(summary.leastAvailable,[])
  assert.equal(diskCsv(matchingDisks([],'','all','all',defaultSort)),header)
})

test('0、69、70、89、90、100 按 df 原值分档，两端都计入',()=>{
  const rows = [0,69,70,89,90,100].map(value=>disk('/'+value,value))
  assert.deepEqual(summarizeDisks(rows).counts,{all:6,low:2,medium:2,high:2,unknown:0})
  for (const [level,expected] of [['low',[0,69]],['medium',[70,89]],['high',[90,100]]]) {
    const {matches} = filterGroupedDisks(rows,'',level,'all')
    assert.deepEqual(matches.map(row=>row.usePercent),expected)
    assert.equal(summarizeDisks(matches).counts[level],2)
  }
})

test('0 到 100 的每个整数只落入一档，与既有筛选计数一致',()=>{
  const rows = Array.from({length:101},(_,i)=>disk('/data/'+i,i))
  const {counts} = summarizeDisks(rows)
  assert.deepEqual(counts,{all:101,low:70,medium:20,high:11,unknown:0})
  for (const row of rows) {
    const value = row.usePercent
    const level = value<70?'low':value<90?'medium':'high'
    assert.equal(summarizeDisks([row]).counts[level],1)
  }
  assert.deepEqual(counts,filterGroupedDisks(rows,'missing','unknown','home').counts)
})

test('保留空间和 KiB 独立取整不参与反推使用率、已用或可用',()=>{
  const reserved = disk('/data',90,{totalKib:300,usedKib:179,availableKib:21})
  const rounded = disk('/tmp',50,{totalKib:3,usedKib:2,availableKib:2})
  const summary = summarizeDisks([reserved,rounded])
  assert.deepEqual(summary.totals,{totalKib:303n,usedKib:181n,availableKib:23n})
  assert.deepEqual(summary.counts,{all:2,low:1,medium:0,high:1,unknown:0})
  assert.deepEqual(summary.highestUsage,[reserved,rounded])
  assert.deepEqual(summary.leastAvailable,[rounded,reserved])
})

test('同源跨分类和同类多挂载逐行累加，五类总量与完整快照相等',()=>{
  const rows = [disk('/',20),disk('/home/a',20),disk('/srv/a',20),disk('/var/b',20)]
  const {groups,totals,counts} = summarizeDisks(rows)
  assert.equal(counts.all,4)
  assert.deepEqual(totals,{totalKib:400n,usedKib:80n,availableKib:320n})
  assert.deepEqual(groups,summarizeDiskGroups(rows))
  assert.deepEqual(groups.data,{count:2,totalKib:200n})
  assert.equal(Object.values(groups).reduce((n,g)=>n+g.totalKib,0n),totals.totalKib)
  assert.deepEqual(diskTotals(rows),{totalKib:totals.totalKib,availableKib:totals.availableKib})
})

test('三列各自超过安全整数时先转 BigInt，保留相邻 KiB 的个位',()=>{
  const max = Number.MAX_SAFE_INTEGER
  const rows = [max,max-1].flatMap((totalKib,i)=>[
    disk('/a'+i,100,{totalKib,usedKib:totalKib}),disk('/b'+i,0,{totalKib,availableKib:totalKib}),
  ])
  const {totals} = summarizeDisks(rows)
  assert.deepEqual(totals,{totalKib:36028797018963962n,usedKib:18014398509481981n,availableKib:18014398509481981n})
  assert.deepEqual(summarizeDisks(rows.toReversed()).totals,totals)
})

test('两组前三名独立排名，零可用有效，同值按挂载点升序截取',()=>{
  const rows = Object.freeze([
    disk('/z',100),disk('/a',100),disk('/b',100),disk('/A',100),
    disk('/large',99,{totalKib:100000,usedKib:99000,availableKib:1000}),
  ])
  for (const input of [rows,rows.toReversed()]) {
    const summary = summarizeDisks(input)
    assert.deepEqual(mounts(summary.highestUsage),['/A','/a','/b'])
    assert.deepEqual(mounts(summary.leastAvailable),['/A','/a','/b'])
  }
  const small = disk('/small',0,{totalKib:1,availableKib:1})
  const mixed = summarizeDisks([rows[4],rows[0],small,disk('/mid',50)])
  assert.deepEqual(mounts(mixed.highestUsage),['/z','/large','/mid'])
  assert.deepEqual(mounts(mixed.leastAvailable),['/z','/small','/mid'])
})

test('最少可用按原始 KiB 排，换算显示相同也能区分',()=>{
  const max = Number.MAX_SAFE_INTEGER
  const rows = [max,max-1,max-2,max-3].map((availableKib,i)=>disk('/'+i,0,{totalKib:max,availableKib}))
  assert.equal(new Set(rows.map(r=>formatCapacity(r.availableKib))).size,1)
  assert.deepEqual(mounts(summarizeDisks(rows).leastAvailable),['/3','/2','/1'])
})

test('主键和挂载点完全并列时稳定保留输入顺序，不按来源重排',()=>{
  const rows = ['z','a','q','b'].map(source=>disk('/same',70,{source}))
  const {highestUsage,leastAvailable} = summarizeDisks(Object.freeze(rows))
  assert.deepEqual(highestUsage,rows.slice(0,3))
  assert.deepEqual(leastAvailable,rows.slice(0,3))
})

const invalid = [-1,0.5,NaN,Infinity,-Infinity,Number.MAX_SAFE_INTEGER+1,undefined,null,'90',true,[],{}]

test('异常百分比只计为未知，仍可统计容量和参与最少可用排名',()=>{
  const rows = [...invalid,69.9,89.9,101,'90%'].map((usePercent,i)=>disk('/var/'+i,80,{usePercent}))
  const summary = summarizeDisks(rows)
  assert.deepEqual(summary.counts,{all:rows.length,low:0,medium:0,high:0,unknown:rows.length})
  assert.deepEqual(summary.highestUsage,[])
  assert.deepEqual(mounts(summary.leastAvailable),['/var/0','/var/1','/var/10'])
  assert.equal(summary.totals.usedKib,80n*BigInt(rows.length))
  assert.deepEqual(filterGroupedDisks(rows,'POOL','unknown','data').matches,rows)
})

test('无效总容量不进入三列和排名，保留分类数量、使用率计数与原始值',()=>{
  const rows = [0,...invalid].map((totalKib,i)=>disk('/srv/'+i,100,{totalKib}))
  const n = rows.length
  const summary = summarizeDisks([...rows,disk('/srv/ok',80)])
  assert.deepEqual(summary.groups.data,{count:n+1,totalKib:100n})
  assert.deepEqual(summary.totals,{totalKib:100n,usedKib:80n,availableKib:20n})
  assert.deepEqual(summary.skipped,{totalKib:n,usedKib:n,availableKib:n})
  assert.deepEqual(summary.counts,{all:n+1,low:0,medium:1,high:n,unknown:0})
  assert.deepEqual(mounts(summary.highestUsage),['/srv/ok'])
  assert.deepEqual(mounts(summary.leastAvailable),['/srv/ok'])
  assert.deepEqual(rows.map(row=>row.totalKib),[0,...invalid])
  const bad = summarizeDisks(rows)
  assert.deepEqual(bad.totals,{totalKib:0n,usedKib:0n,availableKib:0n})
  assert.deepEqual(bad.highestUsage,[])
  assert.deepEqual(bad.leastAvailable,[])
})

for (const key of ['usedKib','availableKib']) {
  test(key+' 缺失、越界和非安全整数只排除对应字段，0 和总容量两端有效',()=>{
    const rows = [...invalid,101].map((value,i)=>disk('/'+i,90,{[key]:value}))
    const n = BigInt(rows.length)
    const summary = summarizeDisks(rows)
    assert.equal(summary.totals.totalKib,n*100n)
    assert.equal(summary.totals[key],0n)
    assert.equal(summary.skipped[key],rows.length)
    assert.equal(summary.highestUsage.length,3)
    assert.equal(summary.leastAvailable.length,key==='availableKib'?0:3)
    const validKey = key==='usedKib'?'availableKib':'usedKib'
    assert.equal(summary.totals[validKey],n*(key==='usedKib'?10n:90n))
    assert.equal(summary.skipped[validKey],0)
    for (const row of rows) assert.equal(validDiskCapacity(row,key),false)
    for (const value of [0,100]) assert.equal(validDiskCapacity(disk('/',value),key),true)
  })
}

test('非字符串挂载点在排名和搜索中按空串处理，同源行仍可匹配',()=>{
  const bad = disk(null,90)
  const rows = [disk('/ok',90),bad]
  const summary = summarizeDisks(rows)
  assert.deepEqual(mounts(summary.highestUsage),['','/ok'])
  assert.deepEqual(mounts(summary.leastAvailable),['','/ok'])
  const {matches} = filterGroupedDisks(rows,'PoOl','high','other')
  assert.deepEqual(mounts(matches),['/ok',''])
  assert.deepEqual(sortDisks(matches,{column:'usePercent',descending:true}),summary.highestUsage)
  assert.equal(bad.mountPoint,null)
})

test('来源或挂载点与分级、分类取交集，隐藏项始终参与完整排名和容量',()=>{
  const full = summarizeDisks(snapshot)
  assert.deepEqual(full.counts,{all:7,low:1,medium:1,high:5,unknown:0})
  assert.deepEqual(full.totals,{totalKib:800n,usedKib:698n,availableKib:102n})
  assert.deepEqual(mounts(full.highestUsage),['/run','/home/a','/var/log'])
  assert.deepEqual(mounts(full.leastAvailable),['/run','/home/a','/var/log'])
  for (const [query,level,group,expected] of [
    ['  pOoL\t','high','data',['/data/z','/srv/a','/var/log']],
    ['/DaTA','medium','data',['/data/b']],['POOL','high','home',['/home/a']],
    ['tmpfs','high','data',[]],['  ','low','root',['/']],
    ['Pool/data','all','all',[]],['.*','all','all',[]],['90%','all','all',[]],
  ]) {
    const {counts,matches} = filterGroupedDisks(snapshot,query,level,group)
    assert.deepEqual(mounts(matches),expected,query)
    assert.deepEqual(matchingDisks(snapshot,query,level,group,defaultSort),sortDisks(matches,defaultSort))
    assert.deepEqual(counts,full.counts)
    assert.deepEqual(summarizeDisks(snapshot),full)
  }
})

test('交集四键双向排列后 CSV 只有列表六列，完整快照排名不跟随排序',()=>{
  const full = summarizeDisks(snapshot)
  for (const [column,asc,desc] of [
    ['usePercent',[2,3,4],[4,2,3]],['availableKib',[4,2,3],[3,2,4]],
    ['totalKib',[2,4,3],[3,2,4]],['mountPoint',[2,3,4],[4,3,2]],
  ]) {
    for (const descending of [false,true]) {
      const sorted = matchingDisks(snapshot,'pool','high','data',{column,descending})
      const expected = (descending?desc:asc).map(i=>snapshot[i])
      assert.deepEqual(sorted,expected)
      assert.equal(diskCsv(sorted),header+expected.map(r=>
        [r.source,r.mountPoint,r.totalKib,r.usedKib,r.availableKib,r.usePercent+'%'].join(',')+'\r\n').join(''))
      assert.deepEqual(summarizeDisks(snapshot),full)
    }
  }
})

test('零匹配、清除与刷新替换，CSV 保留防公式前缀和引号转义',()=>{
  const matches = rows=>matchingDisks(rows,'DEMO','high','runtime',defaultSort)
  assert.equal(diskCsv(matches(snapshot)),header)
  assert.deepEqual(matchingDisks(snapshot,'','all','all',defaultSort),sortDisks(snapshot,defaultSort))
  const fresh = [disk('/tmp',100,{source:'=demo,"a"'})]
  assert.equal(diskCsv(matches(fresh)),header+"\"'=demo,\"\"a\"\"\",/tmp,100,100,0,100%\r\n")
  const summary = summarizeDisks(fresh)
  assert.deepEqual(summary.highestUsage,fresh)
  assert.deepEqual(summary.leastAvailable,fresh)
  assert.deepEqual(summary.totals,{totalKib:100n,usedKib:100n,availableKib:0n})
  assert.equal(summary.groups.data.count,0)
})

test('2,048 行与 4,096 字节挂载点，ZiB 汇总和千行匹配 CSV 不截断',()=>{
  const max = Number.MAX_SAFE_INTEGER
  const path = '/data/'+'x'.repeat(4090)
  const rows = Object.freeze(Array.from({length:2048},(_,i)=>disk(i?'/data/'+i:path,i%2?0:100,{
    totalKib:max,usedKib:i%2?0:max,availableKib:i%2?max:0,
  })))
  const summary = summarizeDisks(rows)
  const half = 1024n*BigInt(max)
  assert.deepEqual(summary.totals,{totalKib:2n*half,usedKib:half,availableKib:half})
  assert.equal(formatDiskTotal(summary.totals.totalKib),'16 ZiB')
  assert.deepEqual(summary.counts,{all:2048,low:1024,medium:0,high:1024,unknown:0})
  assert.deepEqual(summary.groups.data,{count:2048,totalKib:2n*half})
  assert.deepEqual(mounts(summary.highestUsage),['/data/10','/data/100','/data/1000'])
  assert.deepEqual(summary.leastAvailable,summary.highestUsage)
  assert.deepEqual(matchingDisks(rows,path,'high','data',defaultSort),[rows[0]])
  const lines = diskCsv(matchingDisks(rows,'Pool','high','data',defaultSort)).split('\r\n')
  assert.equal(lines.length,1026)
  assert.equal(lines.at(-2),'/dev/Pool,'+path+','+max+','+max+',0,100%')
})
