import { matchesMarketTags, symbolTags } from '../../../../market-data/symbolTags.ts';

export type SearchableSymbol = {
  id?: string;
  source?: string | null;
  server?: string;
  sourceLabel?: string;
  brokerKey?: string;
  logoUrl?: string;
  name: string;
  displayName?: string | null;
  category?: string;
  market?: string;
  tags?: string[];
};

export function searchSymbols(
  symbols: readonly SearchableSymbol[],
  value: string,
  sourceFilter?: string | readonly string[],
  categoryFilter?: string | readonly string[],
): SearchableSymbol[] {
  const query = value.trim().toLowerCase();
  const sourceIds =
    typeof sourceFilter === 'string'
      ? sourceFilter
        ? [sourceFilter]
        : []
      : (sourceFilter ?? []);
  const sourceSymbols = sourceIds.length
    ? symbols.filter((symbol) => {
        const source =
          symbol.source ??
          (symbol.id?.includes(':') ? symbol.id.slice(0, symbol.id.indexOf(':')) : 'mt5');

        return sourceIds.includes(source);
      })
    : symbols;
  const tags =
    typeof categoryFilter === 'string'
      ? categoryFilter
        ? [categoryFilter]
        : []
      : (categoryFilter ?? []);
  const categorizedSymbols = tags.length
    ? sourceSymbols.filter((symbol) => matchesMarketTags(symbol, tags))
    : sourceSymbols;
  if (!query) {
    return [...categorizedSymbols];
  }
  const rank = (symbol: SearchableSymbol) =>
    symbol.name.toLowerCase().startsWith(query)
      ? 0
      : (symbol.displayName ?? '').toLowerCase().startsWith(query)
        ? 1
        : 2;

  return categorizedSymbols
    .filter(
      (symbol) =>
        symbol.name.toLowerCase().includes(query) ||
        (symbol.displayName ?? '').toLowerCase().includes(query) ||
        (symbol.category ?? '').toLowerCase().includes(query) ||
        (symbol.server ?? '').toLowerCase().includes(query) ||
        (symbol.sourceLabel ?? '').toLowerCase().includes(query) ||
        symbolTags(symbol).join(' ').toLowerCase().includes(query),
    )
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
