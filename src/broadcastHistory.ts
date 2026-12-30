export const broadcastHistoryLimit = 20
export const historyCommandLimit = 1024

export function clearBroadcastHistory():readonly string[] {
  return []
}

export function exceedsHistoryLimit(command:string) {
  // A code point uses one or two UTF-16 units. Bound the copy even for a large paste.
  return command.length>historyCommandLimit &&
    (command.length>2*historyCommandLimit || [...command].length>historyCommandLimit)
}

// The caller validates the original single line before dispatch. Never store the
// optional carriage return, target identities or individual outcomes.
export function recordBroadcast(history:readonly string[],command:string,succeeded:number):readonly string[] {
  if (!(succeeded>0) || exceedsHistoryLimit(command) || !command.trim() || history[0]===command) return history
  return [command,...history.filter(entry=>entry!==command).slice(0,broadcastHistoryLimit-1)]
}

// Bound the native menu width. Selection always reads the full entry by index.
export function historyPreview(command:string) {
  const points = [...command]
  return points.length<=32 ? command : points.slice(0,23).join('')+'…'+points.slice(-8).join('')
}
