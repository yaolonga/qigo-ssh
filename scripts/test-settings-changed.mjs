import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { defaults, palettes } from '../src/settings.ts'

// Resolve the extensionless imports used by Vite under Node 22.
register('data:text/javascript,'+encodeURIComponent(`
  export function resolve(id,ctx,next) {
    return next(['./settings','./settingsIo','./settingsSearch'].includes(id) ? id+'.ts' : id,ctx)
  }
`))
const { filterSettings, settingsDraft } = await import('../src/settingsChanged.ts')
const all = ['theme','fontFamily','fontSize','scrollback','cursorStyle','cursorBlink']
const current = Object.freeze({
  theme:'light',fontFamily:'menlo',fontSize:18,scrollback:12000,cursorStyle:'bar',cursorBlink:false,
})
const draft = Object.freeze(settingsDraft(current,'jade'))
const filter = (patch,query='',onlyChanged=true) =>
  filterSettings({...draft,...patch},current,'jade',query,onlyChanged)

function check({changed,matches},expected,visible=expected) {
  assert.equal(changed.size,expected.length)
  assert.deepEqual([...changed],expected)
  assert.equal(matches.size,visible.length)
  assert.deepEqual([...matches],visible)
}

test('六项都等于当前生效值时已修改为零，关闭开关仍能查找非默认项',()=>{
  assert.deepEqual(draft,{...current,theme:'jade',fontSize:'18',scrollback:'12000'})
  check(filter({}),[])
  check(filter({},'光标'),[])
  check(filter({},'光标',false),[],['cursorStyle','cursorBlink'])
  check(filter({},'',false),[],all)
  check(filterSettings(settingsDraft(defaults,'dark'),defaults,'dark','',true),[])
})

for (const id of all) {
  test(`${id} 单独改回默认值计一项，撤销或保存生效后清零`,()=>{
    const next = {...current,[id]:defaults[id]}
    const palette = id==='theme' ? 'dark' : 'jade'
    const edited = settingsDraft(next,palette)
    check(filterSettings(edited,current,'jade','',true),[id])
    check(filterSettings({...edited,[id]:draft[id]},current,'jade','',true),[])
    check(filterSettings(edited,next,palette,'',true),[])
  })
}

test('四套配色逐对比较，同深浅色换配色也只计主题一项',()=>{
  for (const [palette,{mode}] of Object.entries(palettes)) {
    const applied = {...current,theme:mode}
    for (const choice of Object.keys(palettes)) {
      check(filterSettings(settingsDraft(applied,choice),applied,palette,'',true),
        choice===palette ? [] : ['theme'])
    }
  }
})

test('数字按保存时的数值比较，等值写法不计，合法上下限也与生效值比较',()=>{
  check(filter({fontSize:'018.0',scrollback:'1.2e4'}),[])
  for (const [fontSize,scrollback] of [[10,1000],[24,50000]]) {
    const applied = {...current,fontSize,scrollback}
    const input = {fontSize:String(fontSize),scrollback:String(scrollback)}
    check(filter(input),['fontSize','scrollback'])
    check(filterSettings({...draft,...input},applied,'jade','',true),[])
  }
})

test('空白、非数、非有限数、小数和越界数保留为已修改，各字段独立计数',()=>{
  for (const id of ['fontSize','scrollback']) {
    const invalid = id==='fontSize' ? ['9','25','18.5'] : ['999','50001','12000.5']
    for (const value of ['', '  ', 'NaN', 'Infinity', '1e', '18px', ...invalid]) {
      check(filter({[id]:value}),[id])
    }
  }
  check(filter({fontSize:'',scrollback:'1',cursorBlink:true}),['fontSize','scrollback','cursorBlink'])
})

test('布尔和枚举按原值严格比较，不把假值、字符串或未知选项转成生效值',()=>{
  for (const value of [0,'false',null,undefined]) check(filter({cursorBlink:value}),['cursorBlink'])
  check(filter({theme:'light',fontFamily:'Menlo',cursorStyle:'BAR'}),['theme','fontFamily','cursorStyle'])
  check(filter({theme:'unknown'}),['theme'])
})

test('关键词与已修改取交集，全量计数独立于开关、大小写、空白和零匹配',()=>{
  const edits = {fontSize:'',scrollback:'2000',cursorBlink:true}
  const changed = ['fontSize','scrollback','cursorBlink']
  check(filter(edits,'　\t'),changed)
  check(filter(edits,' 光标 '),changed,['cursorBlink'])
  check(filter(edits,' 光标 ',false),changed,['cursorStyle','cursorBlink'])
  check(filter(edits,'  FoNt '),changed,['fontSize'])
  check(filter(edits,'光标样式'),changed,[])
  check(filter(edits,'2000'),changed,[])
  check(filter(edits,'无此项'),changed,[])
  check(filter(edits,'',false),changed,all)
})

test('六项全部修改时保留面板原序，上一份写入生效只移除已追平的项',()=>{
  const edited = settingsDraft(defaults,'ink')
  check(filter(edited),all)
  check(filter(edited,'终端'),all,['theme','fontFamily','fontSize'])
  const previous = {...defaults,fontSize:17,scrollback:15000}
  check(filterSettings(edited,previous,'ink','字号',true),['fontSize','scrollback'],['fontSize'])
  check(filterSettings(edited,defaults,'ink','',true),[])
})

test('只返回六项设置，筛选不写入草稿、生效值或后续结果',()=>{
  const edited = Object.freeze({...draft,theme:'light',extra:'忽略'})
  const result = filterSettings(edited,current,'jade','主题',true)
  check(result,['theme'])
  result.matches.clear()
  assert.equal(result.changed.size,1)
  result.changed.clear()
  check(filterSettings(edited,current,'jade','',true),['theme'])
  check(filter({},'',false),[],all)
})
