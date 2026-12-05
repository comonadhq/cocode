const MAX_RECENT_SEARCHES = 10;

export function rememberSearchQuery(history: ReadonlyArray<string>, value: string) {
  const query = value.trim();
  return query.length === 0
    ? history
    : [query, ...history.filter((previous) => previous !== query)].slice(0, MAX_RECENT_SEARCHES);
}

export function readSearchQueryHistory(value: unknown): ReadonlyArray<string> {
  if (!Array.isArray(value)) return [];
  const queries = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const query = entry.trim();
    if (query.length === 0) continue;
    queries.add(query);
    if (queries.size === MAX_RECENT_SEARCHES) break;
  }
  return [...queries];
}
