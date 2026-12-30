import assert from 'node:assert/strict'
import test from 'node:test'
import {snippetCatalogCsv,snippetCatalogFileName,snippetSummary} from '../src/snippetStats.ts'

const header = '名称,说明,命令字符数\r\n'
const snippet = (name,description='',command='例') => Object.freeze({name,description,command})

test('空库六项均为零，目录函数仅返回表头',()=>{
  assert.deepEqual(snippetSummary([]),{
    total:0,withDescription:0,withoutDescription:0,totalCharacters:0,longestCommand:0,duplicateGroups:0,
  })
  assert.equal(snippetCatalogCsv([]),header)
})

test('空说明和纯空白归入无说明，首尾空白不影响有说明计数，目录保留原文',()=>{
  const rows = Object.freeze([
    snippet('甲'),snippet('乙',' \u3000\u00a0'),snippet('丙','  说明  '),snippet('丁','0'),
  ])
  assert.deepEqual(snippetSummary(rows),{
    total:4,withDescription:2,withoutDescription:2,totalCharacters:4,longestCommand:1,duplicateGroups:0,
  })
  assert.equal(snippetCatalogCsv(rows),header+'甲,,1\r\n乙, \u3000\u00a0,1\r\n丙,  说明  ,1\r\n丁,0,1\r\n')
})

test('汇总与目录都按 Unicode 码点数计算，保留命令首尾空格，组合字符逐码点计数',()=>{
  const rows = [
    snippet('空格','','  船🚢 '),snippet('组合','','e\u0301'),snippet('表情','','🚢🚢🚢'),
  ]
  assert.deepEqual(snippetSummary(rows),{
    total:3,withDescription:0,withoutDescription:3,totalCharacters:10,longestCommand:5,duplicateGroups:0,
  })
  assert.equal(snippetCatalogCsv(rows),header+'空格,,5\r\n组合,,2\r\n表情,,3\r\n')
})

test('同名三条只计一组，区分大小写和内部空白，跨行去除名称首尾空白后分组',()=>{
  const rows = ['任务',' Job ','\u3000任务','job','任 务','任务 ','Job','JOB','__proto__'].map(name=>snippet(name))
  assert.equal(snippetSummary(rows).duplicateGroups,2)
  assert.equal(snippetSummary([...rows,snippet(' __proto__ ')]).duplicateGroups,3)
  assert.equal(snippetSummary([snippet('A'),snippet('a'),snippet('Ａ')]).duplicateGroups,0)
})

test('目录保持完整顺序和同名行，仅含三列，替换等长命令不改变任何导出字节',()=>{
  const rows = Object.freeze([
    Object.freeze({...snippet(' 乙 ','用途','样例甲乙'),id:'local-id',updatedAt:123456,extra:'附加信息'}),
    snippet('甲','','虚构内容🚢'),snippet('乙','备注','另外一条'),
  ])
  const csv = snippetCatalogCsv(rows)
  assert.equal(csv,header+' 乙 ,用途,4\r\n甲,,5\r\n乙,备注,4\r\n')
  for (const {command} of rows) assert.ok(!csv.includes(command))
  assert.equal(snippetCatalogCsv(rows.map(row=>({...row,command:'x'.repeat([...row.command].length)}))),csv)
})

test('名称和说明中逗号、双引号、CR、LF、CRLF 保持在各自单元格',()=>{
  assert.equal(snippetCatalogCsv([
    snippet('甲,"乙"','上\r\n下'),snippet('甲\r乙','说明\n换行'),snippet('"','一,二'),
  ]),header+'"甲,""乙""","上\r\n下",1\r\n"甲\r乙","说明\n换行",1\r\n"""","一,二",1\r\n')
})

test('名称与说明均拦截半角及全角公式前缀，保留前导空白和格式控制字符',()=>{
  for (const prefix of ['=','+','-','@','＝','＋','－','＠','  =','\u3000＋','\u200B-','\uFEFF @',' \u2060\u00a0＝']) {
    const value = prefix+'样例'
    assert.equal(snippetCatalogCsv([snippet(value,value)]),header+"'"+value+",'"+value+',1\r\n')
  }
})

test('制表、回车和换行前缀先加单引号，含公式及引号的字段再做 CSV 转义',()=>{
  assert.equal(snippetCatalogCsv([
    snippet('\t名称','\r说明'),snippet('\n开头',' =SUM(1,"2")'),snippet('+甲,乙',' \u200B\t内容'),
  ]),header+"'\t名称,\"'\r说明\",1\r\n\"'\n开头\",\"' =SUM(1,\"\"2\"\")\",1\r\n\"'+甲,乙\",' \u200B\t内容,1\r\n")
})

test('已有单引号和文本内部的运算符均原样保留',()=>{
  assert.equal(snippetCatalogCsv([snippet("'=示例",'甲+乙=@A-B')]),header+"'=示例,甲+乙=@A-B,1\r\n")
})

test('21,000 条完整目录不截断，4096 字节的单字节和多字节命令分别计数',()=>{
  const rows = Array.from({length:21_000},(_,i)=>snippet('条目'+i))
  const name = 'n'.repeat(128), description = '字'.repeat(341)+'x'
  rows[0] = snippet('首条','','x'.repeat(4096))
  rows[20_999] = snippet(name,description,'🚢'.repeat(1024))
  assert.deepEqual(snippetSummary(rows),{
    total:21_000,withDescription:1,withoutDescription:20_999,
    totalCharacters:20_998+4096+1024,longestCommand:4096,duplicateGroups:0,
  })
  const lines = snippetCatalogCsv(rows).split('\r\n')
  assert.equal(lines.length,21_002)
  assert.equal(lines[1],'首条,,4096')
  assert.equal(lines[21_000],name+','+description+',1024')
  assert.equal(lines[21_001],'')
})

test('文件名按点击时本机日历日期生成，跨年按当地午夜切换并补零',t=>{
  const previous = process.env.TZ
  t.after(()=>{
    if (previous===undefined) delete process.env.TZ
    else process.env.TZ = previous
  })
  process.env.TZ = 'America/New_York'
  assert.equal(snippetCatalogFileName(new Date('2027-01-01T04:59:59Z')),'harbor-snippet-catalog-2026-12-31.csv')
  assert.equal(snippetCatalogFileName(new Date('2027-01-01T05:00:00Z')),'harbor-snippet-catalog-2027-01-01.csv')
})
