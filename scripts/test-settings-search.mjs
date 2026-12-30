import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { cursors, defaults, fonts, palettes } from '../src/settings.ts'

// Node 22 needs explicit extensions for the imports that Vite resolves.
register('data:text/javascript,'+encodeURIComponent(`
  export function resolve(id,ctx,next) {
    return next(id==='./settings' || id==='./settingsIo' ? id+'.ts' : id,ctx)
  }
`))
const { settingLabels } = await import('../src/settingsIo.ts')
const { matchingSettings, settingsMetadata } = await import('../src/settingsSearch.ts')
const ids = query=>[...matchingSettings(query)]
const all = ['theme','fontFamily','fontSize','scrollback','cursorStyle','cursorBlink']

test('面板六项与默认设置、导入预览逐一对应，元数据齐全且标识不重复',()=>{
  assert.deepEqual(settingsMetadata.map(item=>item.id),all)
  assert.deepEqual([...all].sort(),Object.keys(defaults).sort())
  assert.deepEqual(all,Object.keys(settingLabels))
  for (const {id,title,description,keywords} of settingsMetadata) {
    assert.equal(title,settingLabels[id])
    assert.ok(title.trim() && description.trim())
    assert.ok(keywords.length>0 && keywords.every(word=>word.trim()))
    assert.deepEqual(ids(title),[id])
    assert.deepEqual(ids(id.toUpperCase()),[id])
  }
})

test('空串、制表符、换行和全角空格均按面板原序显示全部设置',()=>{
  for (const query of ['', '  ', '\t\n　 ']) assert.deepEqual(ids(query),all)
})

test('中文标题支持连续子串，多项命中保留面板顺序',()=>{
  assert.deepEqual(ids('面与终端'),['theme'])
  assert.deepEqual(ids('终端'),['theme','fontFamily','fontSize'])
  assert.deepEqual(ids('端字'),['fontFamily','fontSize'])
  assert.deepEqual(ids('回溯行'),['scrollback'])
  assert.deepEqual(ids('光标'),['cursorStyle','cursorBlink'])
})

test('说明可按功能、数值范围和单位查找',()=>{
  for (const [term,id] of [
    ['仅保留深浅色','theme'],['等宽','fontFamily'],['24 像素','fontSize'],
    ['1000–50000','scrollback'],['形状','cursorStyle'],['开启或关闭','cursorBlink'],
  ]) assert.deepEqual(ids(term),[id])
})

test('去掉首尾空白，英文关键词忽略大小写并保留内部空格',()=>{
  assert.deepEqual(ids('　FoNt  '),['fontFamily','fontSize'])
  assert.deepEqual(ids('ONt SiZ'),['fontSize'])
  assert.deepEqual(ids('cuRSor'),['cursorStyle','cursorBlink'])
  assert.deepEqual(ids('  bLiNk  '),['cursorBlink'])
  assert.deepEqual(ids('HiStOrY'),['scrollback'])
  assert.deepEqual(ids('font  size'),[])
})

test('匹配任一内置配色、字体或光标选项时显示完整所属设置项',()=>{
  for (const {name} of Object.values(palettes)) assert.deepEqual(ids(name),['theme'])
  for (const [key,{label}] of Object.entries(fonts)) {
    assert.deepEqual(ids(label),['fontFamily'])
    assert.deepEqual(ids(key.toUpperCase()),['fontFamily'])
  }
  for (const [key,label] of Object.entries(cursors)) {
    assert.deepEqual(ids(label),['cursorStyle'])
    assert.deepEqual(ids(key.toUpperCase()),['cursorStyle'])
  }
  assert.deepEqual(ids('monACo'),['fontFamily'])
  assert.deepEqual(ids('deJAVu sans'),['fontFamily'])
})

test('匹配单个字段，不拼接相邻标题、说明或关键词',()=>{
  for (const query of ['主题终端字体','终端字号调整','深海蓝晴空白','块 下划线','光标 闪动']) {
    assert.deepEqual(ids(query),[])
  }
})

test('无匹配返回空集，特殊符号按字面量处理，不搜索操作按钮',()=>{
  for (const query of ['不存在的设置','.*','[','^光标$','恢复默认','导入设置','x'.repeat(10000)]) {
    assert.deepEqual(ids(query),[])
  }
  assert.deepEqual(ids(' / '),['fontFamily'])
})

test('每次筛选独立，修改结果和清空查询均不影响元数据与默认值',()=>{
  const before = structuredClone({settingsMetadata,defaults})
  const result = matchingSettings('')
  result.clear()
  assert.deepEqual(ids('字号'),['fontSize'])
  assert.deepEqual(ids(''),all)
  assert.deepEqual({settingsMetadata,defaults},before)
})
