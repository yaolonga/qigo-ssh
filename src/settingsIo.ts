import { settingsError, type AppSettings } from './settings'

const format = 'harbor-settings'
const version = 1
export const settingsFileLimit = 16 * 1024
export const settingLabels = {
  theme:'界面与终端主题', fontFamily:'终端字体', fontSize:'终端字号',
  scrollback:'滚动回溯行数', cursorStyle:'光标样式', cursorBlink:'光标闪烁',
} satisfies Record<keyof AppSettings,string>

type Key = keyof AppSettings
const keys = Object.keys(settingLabels) as Key[]
const metadata = ['format','version','exportedAt','settings']

// Project both exports and partial imports onto the same six fields.
function snapshot(current:AppSettings) {
  const settings = Object.fromEntries(keys.map(key=>[key,current[key]])) as AppSettings
  const error = settingsError(settings)
  if (error) throw Error(error)
  return settings
}

export function serializeSettings(current:AppSettings, now:Date) {
  return JSON.stringify({format,version,exportedAt:now.toISOString(),settings:snapshot(current)},null,2)
}

export function settingsFileName(now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `harbor-settings-${date}.json`
}

export type SettingsPreview = {
  ignored:string[]
  errors:string[]
  changes:Key[]
  next?:AppSettings
}

function isObject(value:unknown):value is Record<string,unknown> {
  return typeof value==='object' && value!==null && !Array.isArray(value)
}

// JSON.parse keeps only the last occurrence. Check the original keys at the
// two relevant levels so an earlier bad version or setting can't be hidden.
function duplicateFields(text:string) {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  let depth = 0, inSettings = false
  for (const [token,colon] of text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}\[\]]/g)) {
    if (token==='{' || token==='[') depth++
    else if (token==='}' || token===']') depth--
    else if (colon && (depth===1 || (depth===2 && inSettings))) {
      const key:string = JSON.parse(token.slice(0,-1))
      if (depth===1) inSettings = key==='settings'
      if (depth===1 ? !metadata.includes(key) : !Object.hasOwn(settingLabels,key)) continue
      if (seen.has(key)) duplicates.add(key)
      seen.add(key)
    }
  }
  return duplicates
}

export function previewSettings(bytes:ArrayBuffer, current:AppSettings):SettingsPreview {
  if (bytes.byteLength>settingsFileLimit) throw Error('设置文件不能超过 16 KiB。')
  let text:string
  let data:unknown
  try {
    text = new TextDecoder('utf-8',{fatal:true}).decode(bytes)
    data = JSON.parse(text)
  } catch { throw Error('请选择有效的 UTF-8 JSON 文件。') }
  if (!isObject(data) || data.format!==format) throw Error('请选择 harbor-settings 格式的设置文件。')
  if (data.version!==version) throw Error('仅支持版本 1 的设置文件。')
  if (!isObject(data.settings)) throw Error('设置文件缺少有效的 settings 对象。')

  const ignored = [
    ...Object.keys(data).filter(key=>!metadata.includes(key)),
    ...Object.keys(data.settings).filter(key=>!Object.hasOwn(settingLabels,key)).map(key=>'settings.'+key),
  ]
  const errors = Array.from(duplicateFields(text),key=>`${key} 字段重复。`)
  if (Object.hasOwn(data,'exportedAt') &&
      (typeof data.exportedAt!=='string' || !Number.isFinite(Date.parse(data.exportedAt)))) {
    errors.push('exportedAt 必须是有效的导出时间。')
  }

  let next = snapshot(current)
  for (const key of keys) {
    if (!Object.hasOwn(data.settings,key)) continue
    // settingsError returns the first issue. Only carry valid values forward
    // so each following field is checked against a valid baseline.
    const candidate = {...next,[key]:data.settings[key]}
    const error = settingsError(candidate)
    if (error) errors.push(`${key} · ${error}`)
    else next = candidate
  }
  if (errors.length) return {ignored,errors,changes:[]}
  const changes = keys.filter(key=>next[key]!==current[key])
  return changes.length ? {ignored,errors,changes,next} : {ignored,errors,changes}
}
