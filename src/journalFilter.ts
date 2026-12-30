/** Levels that can be identified from the beginning of a journal message. */
export const journalLevels = ['error', 'warn', 'info', 'debug', 'unknown'] as const
export type JournalLevel = typeof journalLevels[number]

export const journalLevelLabels:Record<JournalLevel,string> = {
  error:'错误',
  warn:'警告',
  info:'信息',
  debug:'调试',
  unknown:'未知',
}

export type JournalLevelSelection = readonly JournalLevel[] | ReadonlySet<JournalLevel>

// journalLines prefixes the MESSAGE field with this UTC ISO timestamp. Keep
// the timestamp grammar strict so a message beginning with an arbitrary word
// is not mistaken for a level marker.
const journalTimestamp = /^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\s+/u
const levelWord = /^(error|warn(?:ing)?|info|debug)$/iu
const levelWordPrefix = /^(error|warn(?:ing)?|info|debug)(?=$|[\s:;|\u2013\u2014-])/iu
const bracketLevel = /^\[\s*(error|warn(?:ing)?|info|debug)\s*\]/iu

function normalizeLevel(value:string):Exclude<JournalLevel,'unknown'> {
  return value.toLowerCase()==='warning' || value.toLowerCase()==='warn' ? 'warn' :
    value.toLowerCase()==='error' ? 'error' : value.toLowerCase()==='info' ? 'info' : 'debug'
}

/**
 * Identify an explicit level marker at the start of a displayed journal row.
 * The row may be a raw MESSAGE or the UTC-prefixed line from journalLines.
 */
export function journalLevel(line:string):JournalLevel {
  const message = line.replace(journalTimestamp,'').trimStart()
  const bracket = message.match(bracketLevel)
  if (bracket) return normalizeLevel(bracket[1])
  const bare = message.match(levelWordPrefix)
  if (bare && levelWord.test(bare[1])) return normalizeLevel(bare[1])
  return 'unknown'
}

/** Count every level in the supplied complete snapshot. */
export function journalLevelCounts(lines:readonly string[]):Record<JournalLevel,number> {
  const counts:Record<JournalLevel,number> = {error:0,warn:0,info:0,debug:0,unknown:0}
  for (const line of lines) counts[journalLevel(line)]++
  return counts
}

function hasLevel(selection:JournalLevelSelection, level:JournalLevel) {
  if (selection instanceof Set) return selection.has(level)
  return (selection as readonly JournalLevel[]).includes(level)
}

/** Apply the local keyword search and selected level set to displayed rows. */
export function filterJournalLines(
  lines:readonly string[],
  query:string,
  levels:JournalLevelSelection = journalLevels,
) {
  const needle = query.trim().toLowerCase()
  return lines.filter(line =>
    (!needle || line.toLowerCase().includes(needle)) && hasLevel(levels,journalLevel(line)),
  )
}

// Descriptive aliases keep the pure helpers convenient for callers that name
// the operation as detection or filtering in their own tests.
export const detectJournalLevel = journalLevel
export const countJournalLevels = journalLevelCounts
export const filterJournal = filterJournalLines
