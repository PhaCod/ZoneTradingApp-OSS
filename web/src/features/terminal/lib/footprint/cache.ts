import type { QueryClient } from '@tanstack/react-query';
/** Rewinds and live cutoffs create many immutable query keys. Keep a bounded
 * reuse window, without evicting profiles observed by any visible chart. */
export function pruneFootprintCache(client: QueryClient) {
  const queries = client
    .getQueryCache()
    .getAll()
    .filter(
      (query) =>
        String(query.queryKey[0]).startsWith('footprint-') &&
        !query.getObserversCount() &&
        query.state.fetchStatus !== 'fetching',
    )
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
  let levels = 0;
  for (let i = 0; i < queries.length; i++) {
    const query = queries[i]!;
    const rows =
      (query.state.data as { rows?: unknown[] } | undefined)?.rows?.length ?? 0;
    levels += rows;
    if (i >= 64 || levels > 120000) {
      client.removeQueries({ queryKey: query.queryKey, exact: true });
    }
  }
}
