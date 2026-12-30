import type { AppSettings, Palette } from './settings'
import { matchingSettings, settingsMetadata } from './settingsSearch'

export function settingsDraft(settings:AppSettings, palette:Palette) {
  return {...settings,theme:palette,fontSize:String(settings.fontSize),scrollback:String(settings.scrollback)}
}
export type SettingsDraft = ReturnType<typeof settingsDraft>

export function filterSettings(draft:SettingsDraft, settings:AppSettings, palette:Palette, query:string, onlyChanged:boolean) {
  const changed = new Set<keyof AppSettings>()
  const matches = matchingSettings(query)
  for (const {id} of settingsMetadata) {
    // Use the same conversion as save. Invalid numbers (including '' → 0)
    // cannot equal a valid applied value, so they stay visible for correction.
    const value = id==='fontSize' || id==='scrollback' ? Number(draft[id]) : draft[id]
    const applied = id==='theme' ? palette : settings[id]
    if (value!==applied) changed.add(id)
    else if (onlyChanged) matches.delete(id)
  }
  return {changed,matches}
}
