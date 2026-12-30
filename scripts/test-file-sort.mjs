import assert from 'node:assert/strict'
import test from 'node:test'
import {fileListCsv,fileListSummary,fileModifiedDate} from '../src/fileListSummary.ts'
import {fileSize,nextFileSort,selectedPercent,sortFiles,withFileSize} from '../src/fileSort.ts'

const entry = (name,size,modified=null,kind='file')=>({name,kind,size,modified})
const rows = Object.freeze([
  entry('z.txt',1024,59),
  entry('logs',4096,0,'dir'),
  entry('empty',0,-1),
  entry('alias',8192,60,'other'),
  entry('a.txt',1024,59),
  entry('backup',8,61,'dir'),
  entry('b.txt',1025,1),
].map(Object.freeze))
const names = list=>list.map(row=>row.name)
const ordered = (list,column,descending=false)=>names(sortFiles(list,{column,descending}))
const summarize = (list,selected)=>fileListSummary(list.map(withFileSize),new Set(selected))
const columns = ['name','size','modified']

test('默认和恢复原序都保留混排快照，主动排序不修改原数组或条目',()=>{
  const original = ['z.txt','logs','empty','alias','a.txt','backup','b.txt']
  assert.deepEqual(names(sortFiles(rows,null)),original)
  for (const column of columns) {
    const sorted = sortFiles(rows,nextFileSort(null,column))
    assert.notEqual(sorted,rows)
    assert.ok(sorted.every(row=>rows.includes(row)))
    assert.deepEqual(names(sortFiles(rows,null)),original)
  }
})

test('三键首次点击升序，重复点击反向，切换键重新升序',()=>{
  for (const column of columns) {
    const first = Object.freeze(nextFileSort(null,column))
    const second = nextFileSort(first,column)
    assert.deepEqual(first,{column,descending:false})
    assert.deepEqual(second,{column,descending:true})
    assert.deepEqual(nextFileSort(second,column),first)
    for (const other of columns.filter(key=>key!==column)) {
      assert.deepEqual(nextFileSort(second,other),{column:other,descending:false})
    }
  }
})

test('名称双向按原文比较，目录始终在前，其他类型参与名称排序',()=>{
  assert.deepEqual(ordered(rows,'name'),['backup','logs','a.txt','alias','b.txt','empty','z.txt'])
  assert.deepEqual(ordered(rows,'name',true),['logs','backup','z.txt','empty','b.txt','alias','a.txt'])
  const mixed = ['a','文','A','a2','a10'].map(name=>entry(name,1))
  assert.deepEqual(ordered(mixed,'name'),['A','a','a10','a2','文'])
})

test('大小按字节比较，零有效，忽略目录和其他类型的长度，同值总按名称升序',()=>{
  assert.deepEqual(ordered(rows,'size'),['backup','logs','empty','a.txt','z.txt','b.txt','alias'])
  assert.deepEqual(ordered(rows,'size',true),['backup','logs','b.txt','a.txt','z.txt','empty','alias'])
  assert.equal(fileSize(rows[1]),null)
  assert.equal(fileSize(rows[3]),null)
  assert.equal(fileSize(rows[2]),0)
})

test('修改时间按秒排序，保留纪元前和同一分钟的差异，目录组也切换方向',()=>{
  assert.deepEqual(ordered(rows,'modified'),['logs','backup','empty','b.txt','a.txt','z.txt','alias'])
  assert.deepEqual(ordered(rows,'modified',true),['backup','logs','alias','a.txt','z.txt','b.txt','empty'])
})

test('同值且同名时稳定保留输入顺序，与方向无关',()=>{
  const first = entry('same',4,50)
  const second = entry('same',4,50)
  for (const column of columns) {
    for (const descending of [false,true]) {
      const sorted = sortFiles([first,entry('other',4,50),second],{column,descending})
      assert.ok(sorted.indexOf(first)<sorted.indexOf(second))
    }
  }
})

test('大小缺失、负数、小数、非数字和非有限值都在有效值之后，按名称升序',()=>{
  const invalid = [undefined,null,-1,0.5,NaN,Infinity,-Infinity,'4'].map((value,i)=>entry('x'+i,value))
  const all = [...invalid.toReversed(),entry('zero',0),entry('one',1)]
  for (const row of invalid) assert.equal(fileSize(row),null)
  assert.deepEqual(ordered(all,'size'),['zero','one',...names(invalid)])
  assert.deepEqual(ordered(all,'size',true),['one','zero',...names(invalid)])
  const summary = summarize(all,names(invalid))
  assert.equal(summary.selectedCount,invalid.length)
  assert.equal(summary.selectedBytes,0n)
  assert.equal(summary.totalBytes,1n)
  assert.equal(selectedPercent(summary),0)
  assert.deepEqual(fileListCsv(invalid.map(withFileSize)).split('\r\n').slice(1,-1),
    invalid.map(row=>row.name+',file,0,'))
  assert.equal(invalid[0].size,undefined)
})

test('修改时间缺失、非法或越界在各组末尾，合法端点与清单时间范围一致',()=>{
  const invalid = [null,NaN,Infinity,-Infinity,8.64e12+1,-8.64e12-1,'60'].map((value,i)=>entry('x'+i,1,value))
  invalid.push({name:'x7',kind:'file',size:1})
  const valid = [entry('min',1,-8.64e12),entry('epoch',1,0),entry('max',1,8.64e12)]
  const all = [entry('a',1,null,'dir'),...invalid.toReversed(),...valid,entry('z',1,0,'dir')]
  for (const row of invalid) assert.equal(fileModifiedDate(row.modified),null)
  for (const row of valid) assert.ok(fileModifiedDate(row.modified))
  assert.deepEqual(ordered(all,'modified'),['z','a','min','epoch','max',...names(invalid)])
  assert.deepEqual(ordered(all,'modified',true),['z','a','max','epoch','min',...names(invalid)])
})

test('清单 CSV 跟随表格行序，保留未选项、目录和其他类型，原序可恢复',()=>{
  const original = fileListCsv(rows)
  for (const column of columns) {
    for (const descending of [false,true]) {
      const sorted = sortFiles(rows,{column,descending})
      const csv = fileListCsv(sorted.map(withFileSize))
      assert.deepEqual(csv.split('\r\n').slice(1,-1).map(line=>line.split(',')[0]),names(sorted))
      assert.match(csv,/logs,dir,,1970-01-01T00:00:00.000Z/)
      assert.match(csv,/alias,other,,1970-01-01T00:01:00.000Z/)
    }
  }
  assert.equal(fileListCsv(sortFiles(rows,null).map(withFileSize)),original)
})

test('勾选只按当前普通文件名精确匹配，忽略目录、其他类型、失效和大小写不同的名称',()=>{
  const selected = ['a.txt','empty','backup','alias','gone','Z.txt']
  const summary = summarize(rows,selected)
  assert.equal(summary.selectedCount,2)
  assert.equal(summary.selectedBytes,1024n)
  assert.equal(summary.totalBytes,3073n)
  assert.equal(selectedPercent(summary),33)
  assert.deepEqual(summarize(sortFiles(rows,nextFileSort(null,'size')),selected),summary)
})

test('无勾选和全选分别为 0% 与 100%，选中零字节文件仍计个数',()=>{
  const none = summarize(rows,[])
  assert.equal(none.selectedCount,0)
  assert.equal(none.selectedBytes,0n)
  assert.equal(selectedPercent(none),0)
  const all = summarize(rows,names(rows))
  assert.equal(all.selectedCount,4)
  assert.equal(all.selectedBytes,3073n)
  assert.equal(selectedPercent(all),100)
  const zero = summarize(rows,['empty'])
  assert.equal(zero.selectedCount,1)
  assert.equal(selectedPercent(zero),0)
})

test('全零文件和没有普通文件的目录按 0% 处理',()=>{
  const zero = summarize([entry('first',0),entry('second',0)],['first','second'])
  assert.equal(zero.selectedCount,2)
  assert.equal(zero.totalBytes,0n)
  assert.equal(selectedPercent(zero),0)
  const folders = summarize(rows.filter(row=>row.kind!=='file'),names(rows))
  assert.equal(folders.selectedCount,0)
  assert.equal(folders.totalBytes,0n)
  assert.equal(selectedPercent(folders),0)
})

test('演示目录按大小计算占比，刷新后使用当前列表的文件长度和名称',()=>{
  const selected = ['README.md']
  const demo = summarize([entry('deploy.sh',3840),entry('README.md',3200)],selected)
  assert.equal(demo.totalBytes,7040n)
  assert.equal(demo.selectedBytes,3200n)
  assert.equal(selectedPercent(demo),45)
  assert.equal(selectedPercent(summarize([entry('deploy.sh',1),entry('README.md',2)],selected)),67)
  assert.equal(selectedPercent(summarize([entry('deploy.sh',1)],selected)),0)
})

test('合计超过安全整数时，恰好 12.5% 进位，分母多一个字节时不进位',()=>{
  const files = Array.from({length:8},(_,i)=>entry(String(i),Number.MAX_SAFE_INTEGER))
  const exact = summarize(files,['0'])
  assert.equal(exact.totalBytes,BigInt(Number.MAX_SAFE_INTEGER)*8n)
  assert.equal(selectedPercent(exact),13)
  assert.equal(selectedPercent(summarize([...files,entry('more',1)],['0'])),12)
})

test('满 1,000 项时按已加载文件计算，末行长名称可移至首行，未返回项不参与占比和清单',()=>{
  const long = '样例'.repeat(36)+'.log'
  const files = Array.from({length:999},(_,i)=>entry('item-'+i,1))
  files.push(entry(long,999))
  const sorted = sortFiles(files,{column:'size',descending:true})
  assert.equal(sorted[0].name,long)
  assert.equal(files.at(-1).name,long)
  const summary = summarize(files,[long,'not-loaded'])
  assert.equal(summary.selectedCount,1)
  assert.equal(summary.selectedBytes,999n)
  assert.equal(summary.totalBytes,1998n)
  assert.equal(selectedPercent(summary),50)
  const lines = fileListCsv(sorted.map(withFileSize)).split('\r\n')
  assert.equal(lines.length,1002)
  assert.equal(lines[1],long+',file,999,')
  assert.ok(!lines.some(line=>line.includes('not-loaded')))
})

test('空列表的所有排序和勾选汇总均可用',()=>{
  for (const column of columns) {
    assert.deepEqual(ordered([],column),[])
    assert.deepEqual(ordered([],column,true),[])
  }
  const summary = summarize(sortFiles([],null),['gone'])
  assert.equal(summary.selectedCount,0)
  assert.equal(summary.selectedBytes,0n)
  assert.equal(summary.totalBytes,0n)
  assert.equal(selectedPercent(summary),0)
})
