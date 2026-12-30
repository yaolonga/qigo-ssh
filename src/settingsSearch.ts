import { cursors, fonts, palettes, type AppSettings } from './settings'
import { settingLabels } from './settingsIo'

type SettingId = keyof AppSettings

const details = {
  theme:{
    description:'界面和终端配色，导出设置仅保留深浅色',
    keywords:['颜色','深色','浅色','palette','color',...Object.keys(palettes),...Object.values(palettes).map(p=>p.name)],
  },
  fontFamily:{
    description:'选择终端使用的等宽字体',
    keywords:['字型','font family','monospace',...Object.keys(fonts),...Object.values(fonts).map(f=>f.label)],
  },
  fontSize:{
    description:'调整终端文字大小，范围为 10–24 像素',
    keywords:['font size','px'],
  },
  scrollback:{
    description:'1000–50000 行，减少回溯行数会丢弃超出上限的历史内容',
    keywords:['滚动缓冲区','历史记录','history','buffer'],
  },
  cursorStyle:{
    description:'选择光标的形状',
    keywords:['cursor style',...Object.keys(cursors),...Object.values(cursors)],
  },
  cursorBlink:{
    description:'开启或关闭光标闪烁',
    keywords:['闪动','cursor blink','blinking'],
  },
} satisfies Record<SettingId,{description:string; keywords:string[]}>

// Keep the panel and import preview in the same order. Search only static text.
export const settingsMetadata = (Object.keys(settingLabels) as SettingId[]).map(id=>({
  id, title:settingLabels[id], description:details[id].description, keywords:[id,...details[id].keywords],
}))

export function matchingSettings(query:string) {
  const term = query.trim().toLowerCase()
  const matches = new Set<SettingId>()
  for (const {id,title,description,keywords} of settingsMetadata) {
    if (!term || [title,description,...keywords].some(text=>text.toLowerCase().includes(term))) {
      matches.add(id)
    }
  }
  return matches
}
