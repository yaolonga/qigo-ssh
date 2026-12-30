type Identified = { id:string }

function isId(value:unknown):value is string {
  return typeof value==='string' && value.trim().length>0
}

export function parseSnippetFavorites(value:string|null):Set<string> {
  if (!value) return new Set()
  try {
    const ids:unknown = JSON.parse(value)
    if (Array.isArray(ids)) return new Set(ids.filter(isId))
  } catch {
    // A damaged preference must not prevent opening the library.
  }
  return new Set()
}

export function serializeSnippetFavorites(ids:ReadonlySet<string>) {
  return JSON.stringify([...ids].filter(isId))
}

export function toggleSnippetFavorite(ids:ReadonlySet<string>, id:string) {
  const next = new Set(ids)
  if (isId(id) && !next.delete(id)) next.add(id)
  return next
}

export function favoritesFirst<T extends Identified>(rows:readonly T[], ids:ReadonlySet<string>) {
  const favorites:T[] = [], others:T[] = []
  for (const row of rows) {
    if (ids.has(row.id)) favorites.push(row)
    else others.push(row)
  }
  return favorites.concat(others)
}

// Always reconcile against the full personal library, even during a search.
export function pruneSnippetFavorites(ids:ReadonlySet<string>, rows:readonly Identified[]) {
  if (!ids.size) return new Set<string>()
  const existing = new Set(rows.map(row=>row.id))
  return new Set([...ids].filter(id=>existing.has(id)))
}
