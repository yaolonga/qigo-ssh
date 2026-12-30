import test from 'node:test'
import assert from 'node:assert/strict'
import {terminalExportStats} from '../src/terminalExportStats.ts'
import {maxBytes,maxLines} from '../src/terminalText.ts'

test('空快照没有逻辑行，所有统计包括行号和平均值都为零',()=>{
  assert.deepEqual(terminalExportStats(''),{
    characters:0,emptyLines:0,nonEmptyLines:0,tabLines:0,
    longestLineLength:0,longestLineNumber:0,averageNonEmptyLineLength:0,
  })
})

test('单行没有换行符也计入统计，行号从 1 开始',()=>{
  assert.deepEqual(terminalExportStats('hello'),{
    characters:5,emptyLines:0,nonEmptyLines:1,tabLines:0,
    longestLineLength:5,longestLineNumber:1,averageNonEmptyLineLength:5,
  })
})

test('末尾 LF 只增加总字符数，不增加空行或行长',()=>{
  assert.deepEqual(terminalExportStats('ab\nc\n'),{
    ...terminalExportStats('ab\nc'),characters:5,
  })
})

test('只有 LF 时每个 LF 结束一个空行，最长行并列取第一行',()=>{
  assert.deepEqual(terminalExportStats('\n\n'),{
    characters:2,emptyLines:2,nonEmptyLines:0,tabLines:0,
    longestLineLength:0,longestLineNumber:1,averageNonEmptyLineLength:0,
  })
})

test('开头、行间和末段的连续空行参与编号，平均值仅取非空行',()=>{
  assert.deepEqual(terminalExportStats('\nA\n\n\nBC\n\n'),{
    characters:9,emptyLines:4,nonEmptyLines:2,tabLines:0,
    longestLineLength:2,longestLineNumber:5,averageNonEmptyLineLength:1.5,
  })
})

test('按收到的快照原文计数，保留空格和缩进',()=>{
  assert.deepEqual(terminalExportStats('  \n x \n'),{
    characters:7,emptyLines:0,nonEmptyLines:2,tabLines:0,
    longestLineLength:3,longestLineNumber:2,averageNonEmptyLineLength:2.5,
  })
})

test('一行内多个制表符只计一行，单独的制表符也占一个字符',()=>{
  assert.deepEqual(terminalExportStats('\tX\t\nplain\n\t\n\nZ\t'),{
    characters:15,emptyLines:1,nonEmptyLines:4,tabLines:3,
    longestLineLength:5,longestLineNumber:2,averageNonEmptyLineLength:2.75,
  })
})

test('双宽汉字和 UTF-16 代理对各计一个码点，最长行也按码点比较',()=>{
  assert.deepEqual(terminalExportStats('汉\uD83D\uDE80\n世界啊'),{
    characters:6,emptyLines:0,nonEmptyLines:2,tabLines:0,
    longestLineLength:3,longestLineNumber:2,averageNonEmptyLineLength:2.5,
  })
})

test('组合附加符和零宽连接符分别贡献码点',()=>{
  assert.deepEqual(terminalExportStats('e\u0301\n👩\u200d💻\n界'),{
    characters:8,emptyLines:0,nonEmptyLines:3,tabLines:0,
    longestLineLength:3,longestLineNumber:2,averageNonEmptyLineLength:2,
  })
})

test('并列最长行保留首次出现的行号，纯函数不舍入平均值',()=>{
  assert.deepEqual(terminalExportStats('a\n\ncat\ndog'),{
    characters:10,emptyLines:1,nonEmptyLines:3,tabLines:0,
    longestLineLength:3,longestLineNumber:3,averageNonEmptyLineLength:7/3,
  })
})

test('只按 LF 拆行，其他分隔字符不改变行号',()=>{
  assert.deepEqual(terminalExportStats('a\rb\u2028c\u2029d\nxy'),{
    characters:10,emptyLines:0,nonEmptyLines:2,tabLines:0,
    longestLineLength:7,longestLineNumber:1,averageNonEmptyLineLength:4.5,
  })
})

test('达到快照字节和行数上限时仍统计预览范围以外的最长行',()=>{
  const tail = '\nx'.repeat(maxLines-1)
  const firstLength = maxBytes-tail.length
  const text = 'a'.repeat(firstLength)+tail
  assert.deepEqual(terminalExportStats(text),{
    characters:maxBytes,emptyLines:0,nonEmptyLines:maxLines,tabLines:0,
    longestLineLength:firstLength,longestLineNumber:1,
    averageNonEmptyLineLength:(firstLength+maxLines-1)/maxLines,
  })
})
