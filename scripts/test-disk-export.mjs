import assert from 'node:assert/strict'
import test from 'node:test'
import {defaultSort,diskList,formatCapacity,nextSort} from '../src/diskList.ts'
import {diskCsv,diskFileName,diskTotals,formatDiskTotal} from '../src/diskExport.ts'

const header = '来源,挂载点,总容量 KiB,已用 KiB,可用 KiB,使用率\r\n'
const base = Object.freeze({source:'/dev/demo',mountPoint:'/a',totalKib:120,usedKib:90,availableKib:10,usePercent:90})
const snapshot = Object.freeze([
  Object.freeze({...base,mountPoint:'/b'}),
  Object.freeze({...base,source:'overlay',mountPoint:'/',usedKib:89,availableKib:11,usePercent:89}),
  base,
  Object.freeze({...base,source:'tmpfs',mountPoint:'/run',totalKib:256,usedKib:256,availableKib:0,usePercent:100}),
])

test('从零到 ZiB 按 1024 进位，单行范围的显示与原列表一致',()=>{
  for (const [kib,label] of [
    [0n,'0 KiB'],[1n,'1 KiB'],[1023n,'1023 KiB'],[1024n,'1 MiB'],[1536n,'1.5 MiB'],
    [1024n**2n,'1 GiB'],[1024n**3n,'1 TiB'],[1024n**4n,'1 PiB'],[1024n**5n,'1 EiB'],
    [BigInt(Number.MAX_SAFE_INTEGER),'8 EiB'],[1024n**6n,'1 ZiB'],
  ]) {
    assert.equal(formatDiskTotal(kib),label)
    if (kib<=BigInt(Number.MAX_SAFE_INTEGER)) assert.equal(formatDiskTotal(kib),formatCapacity(Number(kib)))
  }
})

test('先合计原始 KiB 再换算，显示最多两位小数，大数在舍入边界不丢失 1 KiB',()=>{
  const parts = [512,513].map(availableKib=>({...base,mountPoint:'/vol'+availableKib,
    totalKib:1024,usedKib:1024-availableKib,availableKib,usePercent:50}))
  const totals = diskTotals(parts)
  assert.deepEqual(totals,{totalKib:2048n,availableKib:1025n})
  assert.equal(formatDiskTotal(totals.availableKib),'1 MiB')
  assert.equal(formatDiskTotal(1152n),'1.13 MiB')
  const tie = 1152n*1024n**5n
  assert.equal(formatDiskTotal(tie-1n),'1.12 ZiB')
  assert.equal(formatDiskTotal(tie),'1.13 ZiB')
})

test('同一来源的挂载点分别累加，保留空间不算可用，使用率恰好 90% 计入高使用率',()=>{
  const {counts} = diskList(snapshot,'',defaultSort)
  assert.deepEqual(counts,{all:4,high:3})
  assert.deepEqual(diskTotals(snapshot),{totalKib:616n,availableKib:31n})
  assert.deepEqual(diskTotals(snapshot.toReversed()),diskTotals(snapshot))
  assert.deepEqual(diskTotals([snapshot[3]]),{totalKib:256n,availableKib:0n})
})

test('按来源或挂载点筛选只改变导出行，完整快照的计数与容量不变',()=>{
  for (const [query,mounts] of [['  DeMo ',['/a','/b']],['/RUN',['/run']],['missing',[]]]) {
    const {counts,matches} = diskList(snapshot,query,defaultSort)
    assert.deepEqual(counts,{all:4,high:3})
    assert.deepEqual(diskTotals(snapshot),{totalKib:616n,availableKib:31n})
    const lines = diskCsv(Object.freeze(matches)).trimEnd().split('\r\n')
    assert.deepEqual(lines.slice(1).map(line=>line.split(',')[1]),mounts)
  }
})

test('CSV 沿用列表两种排序及反向顺序，同值按挂载点升序',()=>{
  const available = nextSort(defaultSort,'availableKib')
  const rows = [...snapshot,{...base,mountPoint:'/small',totalKib:2,usedKib:0,availableKib:2,usePercent:0}]
  for (const [sort,mounts] of [
    [defaultSort,['/run','/a','/b','/','/small']],
    [nextSort(defaultSort,'usePercent'),['/small','/','/a','/b','/run']],
    [available,['/run','/small','/a','/b','/']],
    [nextSort(available,'availableKib'),['/','/a','/b','/small','/run']],
  ]) {
    const {matches} = diskList(rows,'',sort)
    const lines = diskCsv(Object.freeze(matches)).trimEnd().split('\r\n')
    assert.deepEqual(lines.slice(1).map(line=>line.split(',')[1]),mounts)
  }
})

test('仅导出指定六列，原始 KiB 和百分号保留，不添加连接信息或额外字段',()=>{
  const row = Object.freeze({...base,source:'卷一',mountPoint:'/资料',totalKib:Number.MAX_SAFE_INTEGER,
    usedKib:0,availableKib:Number.MAX_SAFE_INTEGER,usePercent:0,sessionId:'fake-session',extra:'hidden'})
  assert.equal(diskCsv([row,snapshot[3]]),header+
    '卷一,/资料,9007199254740991,0,9007199254740991,0%\r\ntmpfs,/run,256,256,0,100%\r\n')
})

test('逗号、双引号、CR、LF 和多行字段正确转义，保留内部空白及普通符号',()=>{
  const row = {...base,source:'"卷",甲',mountPoint:'/甲\r乙\n丙\r\n"丁",戊'}
  assert.equal(diskCsv([row]),header+'"""卷"",甲","/甲\r乙\n丙\r\n""丁"",戊",120,90,10,90%\r\n')
  assert.equal(diskCsv([{...base,source:'卷 =a+b-c@d',mountPoint:'/a  b'}]),
    header+'卷 =a+b-c@d,/a  b,120,90,10,90%\r\n')
})

test('来源和挂载点均先防公式再转义，覆盖空白、BOM、零宽字符和全角前缀',()=>{
  for (const prefix of ['=','+','-','@','＝','＋','－','＠','  =','\uFEFF+','\u200B-','\u3000@',' \t\u200B＝']) {
    const text = prefix+'demo'
    const row = {...base,source:text,mountPoint:text+', "甲"'}
    assert.equal(diskCsv([row]),header+`'${text},"'${text}, ""甲""",120,90,10,90%\r\n`)
  }
})

test('前导制表符、回车和换行也按文本处理',()=>{
  assert.equal(diskCsv([{...base,source:'\t卷',mountPoint:'\r路径'},{...base,source:'\n卷',mountPoint:'\r\n=甲'}]),
    header+`'\t卷,"'\r路径",120,90,10,90%\r\n"'\n卷","'\r\n=甲",120,90,10,90%\r\n`)
})

test('空快照容量和计数为零，空快照和无匹配的 CSV 均只有表头',()=>{
  assert.deepEqual(diskTotals([]),{totalKib:0n,availableKib:0n})
  assert.deepEqual(diskList([],'',defaultSort).counts,{all:0,high:0})
  for (const rows of [[],snapshot]) {
    const {matches} = diskList(rows,'missing',defaultSort)
    assert.equal(matches.length,0)
    assert.equal(diskCsv(matches),header)
  }
})

test('2048 行达到数据上限时精确累计，CSV 保留全部记录和 4096 字节字段',()=>{
  const max = Number.MAX_SAFE_INTEGER
  const rows = Array.from({length:2048},(_,i)=>({...base,mountPoint:'/data/'+i,totalKib:max,
    usedKib:0,availableKib:max,usePercent:0}))
  rows[0] = {...rows[0],totalKib:1,availableKib:1}
  rows[2047] = {...rows[2047],source:'s'.repeat(4096),mountPoint:'/'+'m'.repeat(4095)}
  const sum = 2047n*BigInt(max)+1n
  assert.deepEqual(diskTotals(rows),{totalKib:sum,availableKib:sum})
  assert.equal(formatDiskTotal(sum),'15.99 ZiB')
  const lines = diskCsv(rows).split('\r\n')
  assert.equal(lines.length,2050)
  assert.equal(lines[2048],`${rows[2047].source},${rows[2047].mountPoint},${max},0,${max},0%`)
  assert.equal(lines[2049],'')
})

test('文件名只含固定前缀、补零的本机日期和扩展名，跨年不误用 UTC',()=>{
  process.env.TZ = 'America/New_York'
  assert.equal(diskFileName(new Date(2026,0,2)),'harbor-disks-2026-01-02.csv')
  assert.equal(diskFileName(new Date('2027-01-01T04:59:59Z')),'harbor-disks-2026-12-31.csv')
  assert.equal(diskFileName(new Date('2027-01-01T05:00:00Z')),'harbor-disks-2027-01-01.csv')
})
