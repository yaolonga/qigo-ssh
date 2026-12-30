import { splitGeometry } from './terminalLayout'

// The first share always belongs to the left (or top) pane, regardless of focus.
export const splitPresets = [
  {label:'3:7',ratio:3/10},
  {label:'1:2',ratio:1/3},
  {label:'1:1',ratio:1/2},
  {label:'2:1',ratio:2/3},
  {label:'7:3',ratio:7/10},
] as const

export function nearestSplitPreset(ratio:number, tolerance=.005) {
  if (!(ratio>=0 && ratio<=1) || !Number.isFinite(tolerance) || tolerance<0) return
  let nearest:typeof splitPresets[number] = splitPresets[0]
  for (const preset of splitPresets) {
    // Keep the lower preset at a tie, including floating-point midpoints.
    if (Math.abs(preset.ratio-ratio)+Number.EPSILON < Math.abs(nearest.ratio-ratio)) nearest = preset
  }
  if (Math.abs(nearest.ratio-ratio)<=tolerance+Number.EPSILON) return nearest
}

export function formatSplitPercent(ratio:number) {
  if (!(ratio>=0 && ratio<=1)) return '—'
  // Round once, in tenths of a percent, so the displayed shares add up to 100.
  const first = Math.round((ratio+Number.EPSILON)*1000)
  return `${first/10}% / ${(1000-first)/10}%`
}

export function splitPresetState(width:number, height:number, preferred:number, compact=false) {
  const geometry = splitGeometry(width,height,preferred,compact)
  const nearest = nearestSplitPreset(geometry.ratio)
  const presets = splitPresets.map(preset=>{
    const actual = splitGeometry(width,height,preset.ratio,compact).ratio
    // Several targets can collapse onto one limit. Only mark a reachable preset.
    const limited = Math.abs(actual-preset.ratio)>Number.EPSILON
    return {label:preset.label,actual,limited,pressed:!limited && nearest===preset}
  })
  return {...geometry,presets}
}
