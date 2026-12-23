import type { MarketSymbol } from '../../../market-data/api.ts';
import { dedupeServerSymbols } from '../../../market-data/source.ts';
import { matchesMarketTags, symbolTags } from '../../../market-data/symbolTags.ts';
import type { WorkspaceRecord } from '../../../workspaces/types.ts';

export interface WorkspaceSearchSource {
  items: readonly WorkspaceRecord[];
  openIds: readonly string[];
  activeId: string;
}

export type SearchEntry =
  | {
      kind: 'workspace';
      id: string;
      name: string;
      open: boolean;
      active: boolean;
      /** e.g. "XAUUSD · 5m +2" */
      paneSummary: string;
    }
  | { kind: 'symbol'; symbol: MarketSymbol };

export interface SearchGroup {
  id: 'workspaces' | 'instruments';
  entries: SearchEntry[];
}

export interface SearchModel {
  groups: SearchGroup[];
  /** Keyboard order across every group. */
  flat: SearchEntry[];
}

const MAX_WORKSPACES = 8;
const MAX_IDLE_WORKSPACES = 5;

/** Case- and diacritic-insensitive form ("Phiên Á" → "phien a", "Đêm" → "dem"). */
export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .toLocaleLowerCase()
    .trim();
}

function paneSummary(record: WorkspaceRecord): string {
  const layout = record.document.layout;
  const panes = layout.panes;
  const first = panes.find((pane) => pane.id === layout.activePaneId) ?? panes[0];
  if (!first) {
    return '';
  }

  return `${first.symbol} · ${first.timeframe}${panes.length > 1 ? ` +${panes.length - 1}` : ''}`;
}

function workspaceEntry(
  record: WorkspaceRecord,
  source: WorkspaceSearchSource,
): SearchEntry {
  return {
    kind: 'workspace',
    id: record.id,
    name: record.document.name,
    open: source.openIds.includes(record.id),
    active: record.id === source.activeId,
    paneSummary: paneSummary(record),
  };
}

/** 0 name prefix, 1 word prefix, 2 contains, 3 pane symbol; null = no match. */
function workspaceRank(record: WorkspaceRecord, needle: string): number | null {
  const name = normalizeSearchText(record.document.name);
  if (name.startsWith(needle)) {
    return 0;
  }
  if (name.split(/[\s\-_/·.]+/).some((word) => word.startsWith(needle))) {
    return 1;
  }
  if (name.includes(needle)) {
    return 2;
  }
  const symbols = record.document.layout.panes.map((pane) =>
    normalizeSearchText(pane.symbol),
  );

  return symbols.some((symbol) => symbol.includes(needle)) ? 3 : null;
}

function searchWorkspaces(
  needle: string,
  source: WorkspaceSearchSource | undefined,
): { entries: SearchEntry[]; nameMatch: boolean } {
  if (!source) {
    return { entries: [], nameMatch: false };
  }
  if (!needle) {
    // Idle palette: quick switch between the other open tabs, in tab order.
    return {
      entries: source.openIds
        .filter((id) => id !== source.activeId)
        .map((id) => source.items.find((item) => item.id === id))
        .filter((item): item is WorkspaceRecord => item !== undefined)
        .slice(0, MAX_IDLE_WORKSPACES)
        .map((item) => workspaceEntry(item, source)),
      nameMatch: true,
    };
  }
  const open = (record: WorkspaceRecord) => (source.openIds.includes(record.id) ? 0 : 1);
  const ranked = source.items
    .map((record) => ({ record, rank: workspaceRank(record, needle) }))
    .filter(
      (item): item is { record: WorkspaceRecord; rank: number } => item.rank !== null,
    );

  return {
    entries: rankedWorkspaces(ranked, open, source),
    nameMatch: ranked.some((item) => item.rank < 3),
  };
}

function rankedWorkspaces(
  ranked: Array<{ record: WorkspaceRecord; rank: number }>,
  open: (record: WorkspaceRecord) => number,
  source: WorkspaceSearchSource,
): SearchEntry[] {
  return [...ranked]
    .sort(
      (left, right) =>
        left.rank - right.rank ||
        open(left.record) - open(right.record) ||
        left.record.document.name.localeCompare(right.record.document.name),
    )
    .slice(0, MAX_WORKSPACES)
    .map(({ record }) => workspaceEntry(record, source));
}

function searchMarketSymbols(
  query: string,
  symbols: readonly MarketSymbol[],
  current: string,
  recent: readonly string[],
  sourceFilter?: string | readonly string[],
  categoryFilter?: string | readonly string[],
): MarketSymbol[] {
  const sourceIds =
    typeof sourceFilter === 'string'
      ? sourceFilter
        ? [sourceFilter]
        : []
      : (sourceFilter ?? []);
  const sourceSymbols = sourceIds.length
    ? symbols.filter((item) => sourceIds.includes(item.source))
    : symbols;
  const tags =
    typeof categoryFilter === 'string'
      ? categoryFilter
        ? [categoryFilter]
        : []
      : (categoryFilter ?? []);
  const categorizedSymbols = tags.length
    ? sourceSymbols.filter((item) => matchesMarketTags(item, tags))
    : sourceSymbols;
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) {
    const names = [...new Set([current, ...recent])];
    const recentSymbols = names
      .map((name) => categorizedSymbols.find((item) => item.id === name))
      .filter((item): item is MarketSymbol => item !== undefined);

    return dedupeServerSymbols(
      [
        ...recentSymbols,
        ...categorizedSymbols.filter((item) => !names.includes(item.id)),
      ],
      current,
    );
  }
  const rank = (item: MarketSymbol) =>
    item.name.toLocaleLowerCase().startsWith(needle)
      ? 0
      : (item.displayName ?? '').toLocaleLowerCase().startsWith(needle)
        ? 1
        : 2;

  return dedupeServerSymbols(
    categorizedSymbols
      .filter((item) =>
        `${item.name} ${item.displayName ?? ''} ${item.category ?? ''} ${item.source} ${item.server ?? ''} ${item.sourceLabel ?? ''} ${symbolTags(item).join(' ')}`
          .toLocaleLowerCase()
          .includes(needle),
      )
      .map((item, index) => ({ item, index, rank: rank(item) }))
      .sort((left, right) => left.rank - right.rank || left.index - right.index)
      .map(({ item }) => item),
    current,
  );
}

/**
 * Palette results: matching workspaces (open before closed) above instruments.
 * With an empty query only the other open workspaces are offered.
 */
export function buildSearchEntries({
  query,
  symbols,
  recent,
  current,
  workspaces,
  sourceFilter,
  categoryFilter,
}: {
  query: string;
  symbols: readonly MarketSymbol[];
  recent: readonly string[];
  current: string;
  workspaces?: WorkspaceSearchSource;
  sourceFilter?: string | readonly string[];
  /** Selected market tags (symbolTags ids), combined with AND. */
  categoryFilter?: string | readonly string[];
}): SearchModel {
  const { entries: workspaceEntries, nameMatch } = searchWorkspaces(
    normalizeSearchText(query),
    workspaces,
  );
  const matchedSymbols = searchMarketSymbols(
    query,
    symbols,
    current,
    recent,
    sourceFilter,
    categoryFilter,
  );
  const symbolEntries: SearchEntry[] = matchedSymbols.map((symbol) => ({
    kind: 'symbol',
    symbol,
  }));
  const needle = query.trim().toLocaleLowerCase();
  // Typing a symbol and pressing Enter must still pick the instrument: workspaces
  // lead only when their name matches and no instrument matches the query exactly.
  const exactSymbol = matchedSymbols.some(
    (item) =>
      item.name.toLocaleLowerCase() === needle || item.id.toLocaleLowerCase() === needle,
  );
  const workspacesFirst = !symbolEntries.length || (nameMatch && !exactSymbol);
  const workspaceGroup: SearchGroup[] = workspaceEntries.length
    ? [{ id: 'workspaces', entries: workspaceEntries }]
    : [];
  const instrumentGroup: SearchGroup = { id: 'instruments', entries: symbolEntries };
  const groups: SearchGroup[] = workspacesFirst
    ? [...workspaceGroup, instrumentGroup]
    : [instrumentGroup, ...workspaceGroup];

  return { groups, flat: groups.flatMap((group) => group.entries) };
}

export function searchEntryKey(entry: SearchEntry): string {
  return entry.kind === 'workspace'
    ? `workspace:${entry.id}`
    : `symbol:${entry.symbol.id}`;
}
