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

// IPC and v1 backups only know the dark/light base. The WebView remembers
// the exact palette separately and never adds it to a settings payload.
export const palettes = {
  dark: {
    name:'深海蓝', mode:'dark',
    terminal:{
      background:'#0b1423', foreground:'#d6e2f1', cursor:'#73c7ff', cursorAccent:'#0b1423', selectionBackground:'#29496b',
      black:'#1c2b40', brightBlack:'#7b91ad', red:'#ff828c', brightRed:'#ff9b9e',
      green:'#52dcb0', brightGreen:'#66e6bc', blue:'#74acff', brightBlue:'#87bbff',
      cyan:'#4bd3ed', brightCyan:'#83e6f8', yellow:'#f5c679', brightYellow:'#ffdb92',
      magenta:'#c4a1ff', brightMagenta:'#d8baff', white:'#c6d6ec', brightWhite:'#f1f7ff',
    },
  },
  light: {
    name:'晴空白', mode:'light',
    terminal:{
      background:'#f8fafc', foreground:'#26364a', cursor:'#1664c8', cursorAccent:'#ffffff', selectionBackground:'#bfdafa',
      black:'#192435', brightBlack:'#586677', red:'#b8283d', brightRed:'#c7352f',
      green:'#126842', brightGreen:'#00775e', blue:'#164fa8', brightBlue:'#2064c0',
      cyan:'#006776', brightCyan:'#00788b', yellow:'#805200', brightYellow:'#9a5700',
      magenta:'#813889', brightMagenta:'#9b377a', white:'#596475', brightWhite:'#39485b',
    },
  },
  ink: {
    name:'曜石黑', mode:'dark',
    terminal:{
      background:'#0c0c0e', foreground:'#e6e3e1', cursor:'#ffb273', cursorAccent:'#171412', selectionBackground:'#55412e',
      black:'#262629', brightBlack:'#93939b', red:'#fa7b74', brightRed:'#ff9891',
      green:'#95d989', brightGreen:'#b1e48d', blue:'#82b1fa', brightBlue:'#a7c6ff',
      cyan:'#77d4cf', brightCyan:'#9de4dc', yellow:'#ffba74', brightYellow:'#ffcf87',
      magenta:'#e2a2db', brightMagenta:'#eeb9ec', white:'#dcd6d1', brightWhite:'#fff7ec',
    },
  },
  jade: {
    name:'竹青绿', mode:'light',
    terminal:{
      background:'#f0f6ed', foreground:'#213f34', cursor:'#127257', cursorAccent:'#ffffff', selectionBackground:'#b7ddc5',
      black:'#20392d', brightBlack:'#576b61', red:'#ae3732', brightRed:'#b7393f',
      green:'#285e34', brightGreen:'#006044', blue:'#255892', brightBlue:'#23639a',
      cyan:'#00675e', brightCyan:'#00746c', yellow:'#80590d', brightYellow:'#8e5315',
      magenta:'#86427f', brightMagenta:'#a03876', white:'#52695b', brightWhite:'#304e40',
    },
  },
} as const
export type Palette = keyof typeof palettes

export function isPalette(id:string|null):id is Palette {
  return id!==null && Object.hasOwn(palettes,id)
}

export function terminalOptions(s:AppSettings, palette:Palette = s.theme) {
  return {
    fontFamily:fonts[s.fontFamily].stack, fontSize:s.fontSize, theme:palettes[palette].terminal,
    scrollback:s.scrollback, cursorStyle:s.cursorStyle, cursorBlink:s.cursorBlink,
  }
}
