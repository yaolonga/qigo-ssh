// The production path always uses the installed Vite and official type packages.
// With --preview-runtime a local Playwright/React installation can also run a
// browser-only smoke build. It never writes the desktop's dist/ directory.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

function run(bin,args,cwd='.') {
  const r = spawnSync(bin,args,{cwd,stdio:'inherit'})
  if (r.error) throw r.error
  if (r.status !== 0) process.exit(r.status ?? 1)
}
const flag = process.argv.indexOf('--preview-runtime')
if (flag < 0) {
  const cli = file => resolve('node_modules',file)
  run(process.execPath,[cli('typescript/bin/tsc'),'--noEmit'])
  run(process.execPath,[cli('vite/bin/vite.js'),'build'])
} else {
  const runtime = resolve(process.argv[flag+1])
  const work = resolve('.local/preview')
  const out = resolve('dist-preview')
  const deps = join(runtime,'space-ts-deps/node_modules')
  const trace = join(runtime,'node_modules/playwright-core/lib/vite/traceViewer')
  const write = (name,content) => writeFileSync(join(work,name),content)
  console.log('Offline browser preview only · React + xterm.js + Bun · no native IPC or Vite')
  mkdirSync(out,{recursive:true})
  mkdirSync(work,{recursive:true})
  for (const name of ['react','react-dom','scheduler','@types/react','@types/react-dom','csstype']) {
    cpSync(join(deps,name), join(work,'node_modules',name),{recursive:true})
  }
  cpSync('src',join(work,'src'),{recursive:true,filter:path=>!path.endsWith('main.tsx')})
  const find = (dir,ext) => join(dir,readdirSync(dir).find(f=>f.startsWith('xtermModule') && f.endsWith(ext)))
  cpSync(find(join(trace,'assets'),'.js'),join(work,'xterm.js'))
  cpSync(find(trace,'.css'),join(work,'xterm.css'))
  write('term.js', "import xt from './xterm.js'; export const {Terminal,FitAddon}=xt")
  write('tsconfig.json',JSON.stringify({
    extends:'../../tsconfig.json', include:['src','term.d.ts'],
    compilerOptions:{paths:{
      '@xterm/xterm':['./term'],'@xterm/addon-fit':['./term'],'@xterm/xterm/css/xterm.css':['./xterm.css'],
    }},
  }))
  // Playwright's compiled ESM bundle does not include upstream declarations.
  write('term.d.ts',`
    export class FitAddon { fit():void }
    type Cell = {getWidth():number; getChars():string}
    export class Terminal {
      constructor(options:Record<string,unknown>)
      options:Record<string,unknown>
      cols:number; rows:number
      open(el:HTMLElement):void; loadAddon(a:FitAddon):void; clear():void; focus():void; dispose():void
      onData(fn:(s:string)=>void):void; onResize(fn:(size:{cols:number;rows:number})=>void):{dispose():void}
      attachCustomKeyEventHandler(fn:(e:KeyboardEvent)=>boolean):void
      hasSelection():boolean; getSelection():string
      write(b:Uint8Array):void; writeln(s:string):void; input(data:string):void
      element?:HTMLElement; textarea?:HTMLTextAreaElement
      buffer:{active:{length:number; viewportY:number; getNullCell():Cell; getLine(y:number):{
        isWrapped:boolean; getCell(x:number,cell:Cell):Cell|undefined
        translateToString(trimRight:boolean,start:number,end:number):string
      }|undefined}}
      scrollToLine(line:number):void
      onWriteParsed(fn:()=>void):{dispose():void}
      onScroll(fn:(y:number)=>void):{dispose():void}
    }`)
  write('src/main.tsx',`
    import {createRoot} from 'react-dom/client'
    import App from './App'
    import {preview} from './preview'
    createRoot(document.getElementById('root')!).render(<App api={preview}/>)`)
  run(process.execPath,[join(deps,'typescript/bin/tsc'),'--noEmit'],work)
  run('bun',['build','./src/main.tsx','--outdir',out,'--target','browser','--production'],work)
  // Inline the offline preview so it opens directly from a file without a server.
  const script = readFileSync(join(out,'main.js'),'utf8').replace(/<\/script/gi,'<\\/script')
  const style = readFileSync(join(out,'main.css'),'utf8')
  const icon = readFileSync('src/icon.png').toString('base64')
  writeFileSync(join(out,'index.html'),readFileSync('index.html','utf8')
    .replace('/src/icon.png','data:image/png;base64,' + icon)
    .replace('<script type="module" src="/src/main.tsx"></script>',()=>'<script>' + script + '</script>')
    .replace('</head>',()=>'<style>' + style + '</style></head>'))
  cpSync('scripts/check-preview.tsx', join(work,'check-preview.tsx'))
  run('bun',['check-preview.tsx'],work)
  console.log('Browser preview built in dist-preview/')
}
