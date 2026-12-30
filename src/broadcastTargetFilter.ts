import type { address } from './api'
import type { Tab } from './Terminal'

export type VisibleAction = 'select' | 'invert' | 'clear'

export function filterBroadcastTargets(tabs:readonly Tab[],query:string,checked:ReadonlySet<string>,
  formatAddress:typeof address) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const visible:Tab[] = []
  const selectableIds:string[] = []
  let hiddenSelected = 0
  for (const tab of tabs) {
    const {id,phase,profile} = tab
    if (words.length) {
      const name = profile.name.toLowerCase()
      const endpoint = formatAddress(profile).toLowerCase()
      if (!words.every(word=>name.includes(word) || endpoint.includes(word))) {
        // A disconnected session awaiting removal is no longer a recipient.
        if (phase==='live' && checked.has(id)) hiddenSelected++
        continue
      }
    }
    visible.push(tab)
    if (phase==='live') selectableIds.push(id)
  }
  return {visible,selectableIds,hiddenSelected}
}

export function updateVisibleSelection(checked:ReadonlySet<string>,selectableIds:readonly string[],action:VisibleAction) {
  const next = new Set(checked)
  for (const id of selectableIds) {
    if (action==='select' || (action==='invert' && !checked.has(id))) next.add(id)
    else next.delete(id)
  }
  return next
}
