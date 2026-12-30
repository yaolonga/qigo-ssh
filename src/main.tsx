import { createRoot } from 'react-dom/client'
import { isTauri, invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { open } from '@tauri-apps/plugin-dialog'
import type { Backend, ShellEvent } from './api'
import App from './App'

const desktop: Backend = {
  preview: false,
  invoke: (name, args) => invoke(name, args),
  listen: (id, handler) => listen<ShellEvent>('terminal-' + id, event => handler(event.payload)),
  pickKey: () => open({ multiple: false, directory: false, title: '选择 SSH 私钥' }),
}

async function start() {
  const api = isTauri() ? desktop : (await import('./preview')).preview
  createRoot(document.getElementById('root')!).render(<App api={api} />)
}
void start()
