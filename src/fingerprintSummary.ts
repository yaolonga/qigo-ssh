import type { fingerprintList } from './fingerprintList'

type FingerprintRow = ReturnType<typeof fingerprintList>['matches'][number]
type SummaryFilters = {viaJump:boolean; attention:boolean}

// Only the result of pinned(profile) can establish a pin. An unexpected
// non-boolean result must not clear the full-list write lock.
export function fingerprintSummary(rows:readonly FingerprintRow[]) {
  const counts = {all:rows.length,pinned:0,missing:0,invalid:0}
  let viaJump = 0
  for (const {profile,fixed} of rows) {
    if (fixed===true) counts.pinned++
    else if (fixed===false && profile.fingerprint==null) counts.missing++
    else counts.invalid++
    if (profile.jumpProfileId) viaJump++
  }
  const percent = (count:number)=>counts.all ? Math.round(100*count/counts.all) : 0
  return {
    counts,
    percent:{pinned:percent(counts.pinned),missing:percent(counts.missing),invalid:percent(counts.invalid)},
    viaJump,
    attention:counts.missing+counts.invalid,
  }
}

// Apply both switches to the existing keyword and status matches, before sorting.
export function filterFingerprintSummary(rows:readonly FingerprintRow[], {viaJump,attention}:SummaryFilters) {
  if (!viaJump && !attention) return rows
  return rows.filter(({profile,fixed})=>
    (!viaJump || profile.jumpProfileId) && (!attention || fixed!==true))
}
