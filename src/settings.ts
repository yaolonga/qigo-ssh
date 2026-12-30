export const fonts = {
  default: { label:'默认 · Cascadia Mono', stack:'"Cascadia Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace' },
  menlo: { label:'Menlo / Monaco', stack:'Menlo, Monaco, "Courier New", monospace' },
  dejaVu: { label:'DejaVu Sans Mono', stack:'"DejaVu Sans Mono", "Liberation Mono", monospace' },
}
export const cursors = { block:'块', underline:'下划线', bar:'竖线' }
export type AppSettings = {
  fontSize:number
  fontFamily:keyof typeof fonts
  theme:'dark'|'light'
  scrollback:number
  cursorStyle:keyof typeof cursors
  cursorBlink:boolean
}

export const defaults:AppSettings = {
  fontSize:14, fontFamily:'default', theme:'dark', scrollback:5000, cursorStyle:'block', cursorBlink:true,
}

export function settingsError(s:AppSettings) {
  if (!s || typeof s!=='object') return '应用设置格式无效。'
  if (!Number.isInteger(s.fontSize) || s.fontSize<10 || s.fontSize>24) return '终端字号必须是 10 到 24 的整数。'
  if (!Number.isInteger(s.scrollback) || s.scrollback<1000 || s.scrollback>50000) return '滚动回溯行数必须是 1000 到 50000 的整数。'
  if (typeof s.fontFamily!=='string' || !Object.hasOwn(fonts,s.fontFamily)) return '请选择内置等宽字体。'
  if (s.theme!=='dark' && s.theme!=='light') return '请选择深色或浅色主题。'
  if (typeof s.cursorStyle!=='string' || !Object.hasOwn(cursors,s.cursorStyle)) return '请选择块、下划线或竖线光标。'
  if (typeof s.cursorBlink!=='boolean') return '请选择是否闪烁光标。'
  return ''
}

const themes = {
  dark: {
    background:'#0c1015', foreground:'#ced6e2', cursor:'#62e4c5', selectionBackground:'#314553',
    black:'#141922', red:'#ff757f', brightRed:'#ff8b90', green:'#41d4ad', brightGreen:'#54ddb6',
    blue:'#6ea7ff', brightBlue:'#83b4ff', cyan:'#59cdde', brightCyan:'#92e0f0',
    yellow:'#f1c37d', brightYellow:'#ffda85', brightWhite:'#eef3fb',
  },
  light: {
    background:'#f8fafc', foreground:'#26364a', cursor:'#00775e', cursorAccent:'#ffffff', selectionBackground:'#b9dfed',
    black:'#192435', brightBlack:'#586677', red:'#b8283d', brightRed:'#c7352f',
    green:'#126842', brightGreen:'#00775e', blue:'#164fa8', brightBlue:'#2064c0',
    cyan:'#006776', brightCyan:'#00788b', yellow:'#805200', brightYellow:'#9a5700',
    magenta:'#813889', brightMagenta:'#9b377a', white:'#596475', brightWhite:'#39485b',
  },
}

export function terminalOptions(s:AppSettings) {
  return {
    fontFamily:fonts[s.fontFamily].stack, fontSize:s.fontSize, theme:themes[s.theme],
    scrollback:s.scrollback, cursorStyle:s.cursorStyle, cursorBlink:s.cursorBlink,
  }
}
