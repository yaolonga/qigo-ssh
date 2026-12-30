import type { Tab } from './Terminal'

export type Destination = Pick<Tab,'id'|'profile'>
export type Outcome = {target:Destination; error?:string}

export function broadcastTargets(tabs:Tab[], checked:ReadonlySet<string>) {
  const available = tabs.filter(tab=>tab.phase==='live')
  const selected = available.filter(tab=>checked.has(tab.id))
  return {available,selected}
}

export function broadcastCounts(rows:Outcome[]) {
  const failed = rows.filter(row=>row.error).length
  return {succeeded:rows.length-failed,failed}
}

// Only report local diagnostics. A rejected IPC promise might contain the payload.
export const terminalClosed = '终端连接已关闭'
function failureReason(error:unknown) {
  const reason = error instanceof Error ? error.message : error
  switch (reason) {
    case terminalClosed: case '连接已断开': return terminalClosed
    case '输入队列已满或连接已断开': return reason
    default: return '终端输入失败，请检查连接状态'
  }
}

// Never re-resolve a target by profile ID. A reconnect is a different PTY.
export async function dispatchBroadcast(targets:Destination[], command:string, enter:boolean,
  send:(id:string,data:string,enter:boolean)=>Promise<void>, progress:(rows:Outcome[])=>void) {
  const data = enter ? command+'\r' : command
  const rows:Outcome[] = []
  for (const target of targets) {
    try {
      await send(target.id,data,enter)
      rows.push({target})
    } catch (error) {
      rows.push({target,error:failureReason(error)})
    }
    progress([...rows])
  }
  return rows
}
