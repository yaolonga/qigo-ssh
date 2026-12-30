// Each entry in keys is an alternative. Only Mod follows the platform.
export type Shortcut = {
  group:string
  keys:readonly string[]
  action:string
  scope:string
}

export const helpKey = 'Mod+/'
export const quickKey = 'Mod+K'
const workspaceLimit = '有对话框、正在核对指纹或导入导出连接配置时暂停。'

export const shortcuts:readonly Shortcut[] = [
  {group:'工作区',keys:[helpKey],action:'打开快捷键帮助',
    scope:'焦点在终端输入区、输入框或下拉框时，请点顶栏键盘按钮。'+workspaceLimit},
  {group:'工作区',keys:[quickKey],action:'打开快速连接',
    scope:'在终端和搜索框中也可使用。'+workspaceLimit},
  {group:'工作区',keys:['Escape'],action:'退出专注终端、收起服务器菜单',
    scope:'无对话框且按键传到主窗口时生效。若终端搜索已处理 Esc，专注模式会保留。'},

  {group:'快速连接',keys:['ArrowUp','ArrowDown'],action:'循环选择上一条或下一条',
    scope:'搜索框中有匹配时使用上下方向键。输入法组字时暂停。'},
  {group:'快速连接',keys:['Enter'],action:'连接选中项或切换到已有标签',
    scope:'搜索框中有选中项时按一次。组字或长按重复时不触发。'},
  {group:'快速连接',keys:['Escape'],action:'关闭快速连接',
    scope:'关闭面板，焦点回到打开前的位置。'},

  {group:'终端与搜索',keys:['Ctrl+Shift+C'],action:'复制选中的终端文本',
    scope:'在终端中先选中文本。macOS 也使用 Ctrl。'},
  {group:'终端与搜索',keys:['Mod+F'],action:'搜索当前终端',
    scope:'有当前窗格且无对话框时可用，其他输入框除外。再次按下选中搜索词。'},
  {group:'终端与搜索',keys:['Enter'],action:'下一个匹配',
    scope:'终端搜索框中有匹配时使用，从末尾回到首项。组字时暂停。'},
  {group:'终端与搜索',keys:['Shift+Enter'],action:'上一个匹配',
    scope:'终端搜索框中有匹配时使用，从首项回到末尾。组字时暂停。'},
  {group:'终端与搜索',keys:['Escape'],action:'关闭搜索并聚焦终端',
    scope:'终端搜索已打开且无对话框时可用，其他输入框除外。'},

  {group:'分屏分隔条',keys:['ArrowLeft','ArrowRight'],action:'缩小或放大左侧窗格',
    scope:'左右并排时聚焦分隔条，用左右方向键每次调整 5 个百分点，受最小宽度限制。'},
  {group:'分屏分隔条',keys:['ArrowUp','ArrowDown'],action:'缩小或放大上方窗格',
    scope:'上下排列时聚焦分隔条，用上下方向键每次调整 5 个百分点，受最小高度限制。'},
  {group:'分屏分隔条',keys:['Home','End'],action:'移到允许的起点或终点',
    scope:'聚焦分隔条时，将左侧或上方窗格调到最小或最大。'},

  {group:'对话框',keys:['Escape'],action:'关闭当前对话框或返回上一步',
    scope:'与窗口的关闭按钮作用相同。部分操作忙碌时无法立即关闭。'},
  {group:'对话框',keys:['Escape'],action:'关闭命令广播',
    scope:'发送中只收起面板，已确认的广播会继续。关闭已完成的结果会清空本批。'},
  {group:'对话框',keys:['Escape'],action:'关闭命令片段库或返回列表',
    scope:'新建、编辑、删除确认和导入预览可返回列表。保存或删除中须等待。'},
  {group:'对话框',keys:['Escape'],action:'停止导入后续片段',
    scope:'正在逐条保存时，等待当前一条完成，已保存的片段会保留。'},
]

const labels:Partial<Record<string,string>> = {
  Escape:'Esc',ArrowUp:'↑',ArrowDown:'↓',ArrowLeft:'←',ArrowRight:'→',
}

export function formatShortcut(key:string, platform='') {
  const modifier = /^Mac/i.test(platform) ? 'Cmd+' : 'Ctrl+'
  return labels[key] ?? key.replace(/^Mod\+/,modifier)
}

export function groupShortcuts(items:readonly Shortcut[]) {
  const groups = new Map<string,Shortcut[]>()
  for (const item of items) {
    const group = groups.get(item.group)
    if (group) group.push(item)
    else groups.set(item.group,[item])
  }
  return Array.from(groups,([title,items])=>({title,items}))
}

export function filterShortcuts(query:string) {
  const normalized = query.trim().toLowerCase()
    .replace(/\s+/g,' ').replace(/ ?\+ ?/g,'+').replace(/⌘[ +]?/g,'cmd+')
  if (!normalized) return shortcuts.slice()
  const words = normalized.split(' ')
  return shortcuts.filter(({group,keys,action,scope})=>{
    // Both Ctrl and Meta work for Mod bindings, regardless of the displayed label.
    const names = keys.flatMap(key=>key.startsWith('Mod+')
      ? [formatShortcut(key),formatShortcut(key,'Mac')] : [key,formatShortcut(key)])
    const text = [group,action,scope,...names].join(' ').toLowerCase()
    return words.every(word=>text.includes(word))
  })
}

export function isHelpShortcut(e:Pick<KeyboardEvent,
  'key'|'ctrlKey'|'metaKey'|'altKey'|'shiftKey'|'defaultPrevented'|'isComposing'|'keyCode'|'repeat'>) {
  return e.key==='/' && e.ctrlKey!==e.metaKey && !e.altKey && !e.shiftKey &&
    !e.defaultPrevented && !e.repeat && !e.isComposing && e.keyCode!==229
}
