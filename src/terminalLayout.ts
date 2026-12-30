import type { Tab } from './Terminal'

export type Workspace = {
  tabs:Tab[]
  current:string
  pair?:readonly [string,string]
}

export function openTab({tabs}:Workspace, tab:Tab):Workspace {
  const remaining = tabs.filter(t=>t.profile.id!==tab.profile.id || t.phase!=='closed')
  return {tabs:[...remaining,tab],current:tab.id}
}

// A remote close leaves a readable buffer. Never redirect pending keystrokes
// to a different host just because the current connection went away.
export function updateTab(state:Workspace, id:string, patch:Partial<Tab>):Workspace {
  return {...state,tabs:state.tabs.map(t=>t.id===id ? {...t,...patch} : t)}
}

export function splitTab(state:Workspace, other:string):Workspace {
  const {current,tabs} = state
  if (state.pair || other===current || !tabs.some(t=>t.id===other) || !tabs.some(t=>t.id===current)) return state
  return {...state,pair:[current,other]}
}

export function selectTab(state:Workspace, id:string):Workspace {
  if (state.current===id || !state.tabs.some(t=>t.id===id)) return state
  return state.pair?.includes(id) ? {...state,current:id} : {tabs:state.tabs,current:id}
}

export function removeTab(state:Workspace, id:string):Workspace {
  const tabs = state.tabs.filter(t=>t.id!==id)
  if (state.pair?.includes(id)) {
    return {tabs,current:state.pair[0]===id ? state.pair[1] : state.pair[0]}
  }
  return {...state,tabs,current:state.current===id ? tabs.at(-1)?.id ?? '' : state.current}
}

export const dividerSize = 10
const minWidth = 300, minHeight = 124
export const minSplitHeight = minHeight*2 + dividerSize

export function splitGeometry(width:number, height:number, preferred:number, compact=false) {
  const stacked = compact || width < 2*minWidth + dividerSize
  const span = Math.max(1,(stacked ? height : width) - dividerSize)
  const min = Math.min(.5,(stacked ? minHeight : minWidth)/span)
  const ratio = Math.max(min,Math.min(1-min,preferred))
  return {stacked,span,min,ratio}
}
