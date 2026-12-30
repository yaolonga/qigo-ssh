import assert from 'node:assert/strict'
import test from 'node:test'
import {fileListCsv,fileListExportHint,fileListFileName,fileListSummary} from '../src/fileListSummary.ts'

const entry = (name,kind='file',size=0,modified=null)=>({name,kind,size,modified})
const rows = Object.freeze([
  entry('note.txt','file',12,1),
  entry('子目录','dir',4096,0),
  entry('link','other',8192),
  entry('最大.csv','file',1024,-1),
  entry('empty'),
].map(Object.freeze))
const header = '名称,类型,大小 (B),修改时间 (UTC)\r\n'

test('按完整列表计数，仅普通文件参与总大小和最大文件比较',()=>{
  assert.deepEqual(fileListSummary(rows,new Set()),{
    total:5,counts:{file:3,dir:1,other:1},totalBytes:1036n,
    largest:{name:'最大.csv',size:1024},selectedCount:0,selectedBytes:0n,
  })
})

test('勾选按当前普通文件名精确匹配，忽略目录、其他类型和失效名称，不影响整目录统计',()=>{
  const selected = new Set(['empty','note.txt','子目录','link','最大.CSV','gone'])
  const before = new Set(selected)
  const full = fileListSummary(rows,new Set())
  assert.deepEqual(fileListSummary(rows,selected),{...full,selectedCount:2,selectedBytes:12n})
  assert.deepEqual(selected,before)
  assert.deepEqual(fileListSummary(rows,new Set(rows.map(row=>row.name))),{
    ...full,selectedCount:3,selectedBytes:1036n,
  })
})

test('并列最大取列表首项，只有零字节文件时仍有最大文件',()=>{
  const first = entry('z','file',42)
  const second = entry('a','file',42)
  assert.deepEqual(fileListSummary([first,second],new Set(['a'])).largest,{name:'z',size:42})
  const zero = fileListSummary([entry('z'),entry('a')],new Set(['a']))
  assert.deepEqual(zero.largest,{name:'z',size:0})
  assert.equal(zero.selectedCount,1)
  assert.equal(zero.selectedBytes,0n)
})

test('单项安全整数累加超出 Number 精度时，总大小和勾选大小仍精确',()=>{
  const max = Number.MAX_SAFE_INTEGER
  const list = [entry('a','file',max),entry('b','file',2),entry('c','file',4)]
  const summary = fileListSummary(list,new Set(['a','b']))
  assert.equal(summary.totalBytes,BigInt(max)+6n)
  assert.equal(summary.selectedBytes,BigInt(max)+2n)
})

test('只有目录和其他类型时没有最大文件，仍可导出清单',()=>{
  const list = rows.slice(1,3)
  assert.deepEqual(fileListSummary(list,new Set(['link'])),{
    total:2,counts:{file:0,dir:1,other:1},totalBytes:0n,largest:null,selectedCount:0,selectedBytes:0n,
  })
  assert.equal(fileListExportHint(list,false),null)
  assert.equal(fileListCsv(list),header+'子目录,dir,,1970-01-01T00:00:00.000Z\r\nlink,other,,\r\n')
})

test('空目录汇总归零，禁用导出，纯函数只生成表头',()=>{
  assert.deepEqual(fileListSummary([],new Set(['gone'])),{
    total:0,counts:{file:0,dir:0,other:0},totalBytes:0n,largest:null,selectedCount:0,selectedBytes:0n,
  })
  assert.match(fileListExportHint([],false),/空目录.*无法导出/)
  assert.equal(fileListCsv([]),header)
})

test('未加载和读取中分别提示，刷新期间有上次结果也禁止导出',()=>{
  assert.match(fileListExportHint(undefined,false),/尚未加载.*无法导出/)
  for (const list of [undefined,[],rows]) assert.match(fileListExportHint(list,true),/读取.*无法导出/)
  assert.equal(fileListExportHint(rows,false),null)
})

test('CSV 按原顺序输出所有条目及原始类型，仅普通文件输出字节，Unix 秒转 UTC',()=>{
  assert.equal(fileListCsv(rows),header+
    'note.txt,file,12,1970-01-01T00:00:01.000Z\r\n'+
    '子目录,dir,,1970-01-01T00:00:00.000Z\r\n'+
    'link,other,,\r\n'+
    '最大.csv,file,1024,1969-12-31T23:59:59.000Z\r\n'+
    'empty,file,0,\r\n')
})

test('修改时间缺失、非有限或超出日期范围均留空，不影响其他行',()=>{
  const list = [null,NaN,Infinity,-Infinity,8.64e12+1,-8.64e12-1].map(value=>entry('demo','file',7,value))
  list.push({name:'missing',kind:'dir',size:45},entry('end','other',0,86400))
  assert.equal(fileListCsv(list),header+'demo,file,7,\r\n'.repeat(6)+
    'missing,dir,,\r\nend,other,,1970-01-02T00:00:00.000Z\r\n')
})

test('只取清单四列，额外的内容、路径及内部字段不进入 CSV',()=>{
  const extra = {...entry('demo'),content:'模拟正文',path:'/example/demo',sessionId:'demo-id',selected:true}
  assert.equal(fileListCsv([extra]),header+'demo,file,0,\r\n')
})

test('逗号、引号、CR、LF 和 CRLF 转义后仍属于同一名称',()=>{
  const list = [entry('甲,"乙"'),entry('a\rb\nc','dir'),entry('d\r\n"e"','other')]
  assert.equal(fileListCsv(list),header+'"甲,""乙""",file,0,\r\n"a\rb\nc",dir,,\r\n"d\r\n""e""",other,,\r\n')
})

test('半角和全角公式前缀在 CSV 引号转义前受保护，覆盖前导空白、格式和控制字符',()=>{
  for (const prefix of ['=','+','-','@','＝','＋','－','＠','  =','\u3000＋','\u200B-',' \uFEFF\u200D @','\u0001=']) {
    const name = prefix+'demo'
    const list = [entry(name),entry(name+',"乙"','dir'),entry(name,'other')]
    assert.equal(fileListCsv(list),header+
      `'${name},file,0,\r\n`+
      `"'${name},""乙""",dir,,\r\n`+
      `'${name},other,,\r\n`)
  }
})

test('前导制表符、回车、换行加保护，普通空格和名称内部运算符不改写',()=>{
  const list = ['\t甲',' \r乙','\n丙',' a+b=c@d-1','a\tb'].map(name=>entry(name))
  assert.equal(fileListCsv(list),header+
    "'\t甲,file,0,\r\n\"' \r乙\",file,0,\r\n\"'\n丙\",file,0,\r\n a+b=c@d-1,file,0,\r\na\tb,file,0,\r\n")
})

test('完整处理已显示的 1,000 项，保留末项的长名称，不把汇总行写入 CSV',()=>{
  const list = Array.from({length:1000},(_,i)=>entry('item-'+i,'file',i))
  const last = '长'.repeat(80)+'.txt'
  list[999].name = last
  const summary = fileListSummary(list,new Set([last]))
  assert.equal(summary.total,1000)
  assert.equal(summary.totalBytes,499500n)
  assert.deepEqual(summary.largest,{name:last,size:999})
  assert.equal(summary.selectedBytes,999n)
  const lines = fileListCsv(list).split('\r\n')
  assert.equal(lines.length,1002)
  assert.equal(lines[1000],last+',file,999,')
  assert.equal(lines[1001],'')
})

test('下载文件名只使用本机日期，补零并按当地午夜跨年',t=>{
  const previous = process.env.TZ
  t.after(()=>{
    if (previous===undefined) delete process.env.TZ
    else process.env.TZ = previous
  })
  process.env.TZ = 'America/New_York'
  assert.equal(fileListFileName(new Date(2026,1,3)),'harbor-file-list-2026-02-03.csv')
  assert.equal(fileListFileName(new Date('2027-01-01T04:59:59Z')),'harbor-file-list-2026-12-31.csv')
  assert.equal(fileListFileName(new Date('2027-01-01T05:00:00Z')),'harbor-file-list-2027-01-01.csv')
})
