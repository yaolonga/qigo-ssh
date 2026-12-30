const maxEntries = 20
const maxCodePoints = 256

export type SearchHistory = {
  entries:readonly string[]
  query:string
  browsing?:{index:number; original:string}
}

// Cancelling IME composition can submit the original value again.
export function editSearch(state:SearchHistory, query:string):SearchHistory {
  return query===state.query ? state : {entries:state.entries,query}
}

// Bound the copy even for a large paste. Each Unicode code point takes at
// most two UTF-16 units. Keep the live query and its literal whitespace intact.
export function recordSearch(state:SearchHistory):SearchHistory {
  const {entries,query} = state
  const value = query.length<=maxCodePoints ? query :
    Array.from(query.slice(0,2*maxCodePoints)).slice(0,maxCodePoints).join('')
  if (!value.trim() || value===entries[0]) return state.browsing ? {entries,query} : state
  return {entries:[value,...entries.filter(item=>item!==value).slice(0,maxEntries-1)],query}
}

export function historyDirection(e:Pick<KeyboardEvent,'key'|'altKey'|'shiftKey'|'ctrlKey'|'metaKey'>) {
  if (!e.altKey || e.shiftKey || e.ctrlKey || e.metaKey) return
  if (e.key==='ArrowUp') return 'older'
  if (e.key==='ArrowDown') return 'newer'
}

// Previews leave the order alone. Down past the newest item restores the
// original edit, including when it already was the newest saved query.
export function navigateHistory(state:SearchHistory, direction:'older'|'newer'):SearchHistory {
  const {entries,query,browsing} = state
  if (!browsing && direction==='newer') return state
  const original = browsing?.original ?? query
  const first = entries[0]===original ? 1 : 0
  const index = browsing ? browsing.index + (direction==='older'?1:-1) : first
  if (index>=entries.length) return state
  if (index<first) return {entries,query:original}
  return {entries,query:entries[index],browsing:{index,original}}
}
