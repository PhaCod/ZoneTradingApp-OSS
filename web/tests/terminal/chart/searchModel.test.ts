import { describe, expect, it } from 'vitest';

import {
  buildSearchEntries,
  normalizeSearchText,
  type SearchEntry,
} from '../../../src/features/chart/components/symbol-search-popup/searchModel.ts';
import type { MarketSymbol } from '../../../src/features/market-data/api.ts';
import type { WorkspaceRecord } from '../../../src/features/workspaces/types.ts';

function workspace(id: string, name: string, symbols: string[]): WorkspaceRecord {
  return {
    id,
    revision: 1,
    updatedAt: '2026-12-03T00:00:00Z',
    document: {
      version: 2,
      name,
      layout: {
        version: 1,
        id: `layout-${id}`,
        name,
        arrangement: '1',
        activePaneId: `${id}-0`,
        panes: symbols.map((symbol, index) => ({
          id: `${id}-${index}`,
          symbol,
          timeframe: '5m',
          chartType: 'candles',
          showGrid: true,
          indicators: [],
          settings: { showBidLine: true, showAskLine: true },
          drawings: [],
          viewport: null,
        })),
      },
    },
  } as WorkspaceRecord;
}

const symbols: MarketSymbol[] = [
  { id: 'EURUSD', name: 'EURUSD', displayName: 'Euro', source: 'mt5' },
  { id: 'XAUUSD', name: 'XAUUSD', displayName: 'Gold', source: 'mt5' },
  { id: 'USTEC', name: 'USTEC', displayName: 'Nasdaq', source: 'mt5' },
] as MarketSymbol[];

const source = {
  items: [
    workspace('a', 'Phiên Á', ['XAUUSD']),
    workspace('b', 'Đêm Mỹ', ['USTEC', 'EURUSD']),
    workspace('c', 'Gold scalping', ['XAUUSD']),
    workspace('d', 'Swing', ['EURUSD']),
  ],
  openIds: ['a', 'b', 'd'],
  activeId: 'a',
};

const names = (entries: SearchEntry[]) =>
  entries.map((entry) =>
    entry.kind === 'workspace' ? `ws:${entry.name}` : entry.symbol.id,
  );

describe('symbol and workspace search model', () => {
  it('normalizes case and Vietnamese diacritics', () => {
    expect(normalizeSearchText('  Phiên Á ')).toBe('phien a');
    expect(normalizeSearchText('Đêm Mỹ')).toBe('dem my');
  });

  it('offers the other open workspaces above recent symbols for an empty query', () => {
    const model = buildSearchEntries({
      query: '',
      symbols,
      recent: ['USTEC'],
      current: 'XAUUSD',
      workspaces: source,
    });
    expect(model.groups.map((group) => group.id)).toEqual(['workspaces', 'instruments']);
    expect(names(model.flat)).toEqual([
      'ws:Đêm Mỹ',
      'ws:Swing',
      'XAUUSD',
      'USTEC',
      'EURUSD',
    ]);
  });

  it('matches names without diacritics, ranks prefixes and pane symbols, open first', () => {
    const model = buildSearchEntries({
      query: 'dem',
      symbols,
      recent: [],
      current: 'XAUUSD',
      workspaces: source,
    });
    expect(names(model.groups[0]!.entries)).toEqual(['ws:Đêm Mỹ']);

    const gold = buildSearchEntries({
      query: 'xau',
      symbols,
      recent: [],
      current: 'EURUSD',
      workspaces: source,
    });
    // Pane-symbol-only workspace matches stay below the instrument, so Enter on a
    // typed symbol still changes the symbol; the open workspace comes first.
    expect(gold.groups.map((group) => group.id)).toEqual(['instruments', 'workspaces']);
    expect(names(gold.flat)[0]).toBe('XAUUSD');
    expect(names(gold.groups[1]!.entries)).toEqual(['ws:Phiên Á', 'ws:Gold scalping']);
    expect(gold.groups[1]!.entries[0]).toMatchObject({
      active: true,
      open: true,
      paneSummary: 'XAUUSD · 5m',
    });

    // A workspace name match leads unless an instrument matches exactly.
    const named = buildSearchEntries({
      query: 'gold',
      symbols,
      recent: [],
      current: 'EURUSD',
      workspaces: source,
    });
    expect(names(named.flat)).toEqual(['ws:Gold scalping', 'XAUUSD']);
    const exact = buildSearchEntries({
      query: 'xauusd',
      symbols,
      recent: [],
      current: 'EURUSD',
      workspaces: { ...source, items: [...source.items, workspace('e', 'XAUUSD', [])] },
    });
    expect(names(exact.flat)[0]).toBe('XAUUSD');

    const multi = buildSearchEntries({
      query: 'my',
      symbols,
      recent: [],
      current: 'EURUSD',
      workspaces: source,
    });
    expect(multi.flat[0]).toMatchObject({ paneSummary: 'USTEC · 5m +1' });
  });

  it('ranks symbol name prefixes first and omits workspaces without a source', () => {
    const model = buildSearchEntries({
      query: 'us',
      symbols,
      recent: [],
      current: 'EURUSD',
    });
    expect(model.groups.map((group) => group.id)).toEqual(['instruments']);
    expect(names(model.flat)).toEqual(['USTEC', 'EURUSD', 'XAUUSD']);
  });

  it('filters symbols by chart provider and searches server labels', () => {
    const feeds: MarketSymbol[] = [
      ...symbols,
      {
        id: 'mt5-ftmo:XAUUSDm',
        name: 'XAUUSDm',
        source: 'mt5-ftmo',
        server: 'FTMO-Demo',
      },
    ];
    const filtered = buildSearchEntries({
      query: '',
      symbols: feeds,
      recent: [],
      current: 'XAUUSD',
      sourceFilter: 'mt5-ftmo',
    });
    expect(names(filtered.flat)).toEqual(['mt5-ftmo:XAUUSDm']);

    const byServer = buildSearchEntries({
      query: 'ftmo-demo',
      symbols: feeds,
      recent: [],
      current: 'XAUUSD',
    });
    expect(names(byServer.flat)).toEqual(['mt5-ftmo:XAUUSDm']);
  });

  it('filters by every provider alias and market category', () => {
    const feeds: MarketSymbol[] = [
      {
        id: 'mt5-a:XAUUSD',
        name: 'XAUUSD',
        source: 'mt5-a',
        category: 'Forex',
      },
      {
        id: 'mt5-b:XAUUSDm',
        name: 'XAUUSDm',
        source: 'mt5-b',
        category: 'forex',
      },
      {
        id: 'mt5-c:US30',
        name: 'US30',
        source: 'mt5-c',
        category: 'Indices',
      },
    ];
    const model = buildSearchEntries({
      query: '',
      symbols: feeds,
      recent: [],
      current: '',
      sourceFilter: ['mt5-a', 'mt5-b'],
      categoryFilter: 'forex',
    });

    expect(names(model.flat)).toEqual(['mt5-a:XAUUSD', 'mt5-b:XAUUSDm']);
  });

  it('shows one instrument per MT5 server while keeping the active provider alias', () => {
    const feeds: MarketSymbol[] = [
      {
        id: 'mt5-first:XAUUSD',
        name: 'XAUUSD',
        source: 'mt5-first',
        server: 'ICMarkets-Demo',
      },
      {
        id: 'mt5-second:XAUUSD',
        name: 'XAUUSD',
        source: 'mt5-second',
        server: 'icmarkets-demo',
      },
      {
        id: 'mt5-ftmo:XAUUSD',
        name: 'XAUUSD',
        source: 'mt5-ftmo',
        server: 'FTMO-Demo',
      },
    ];

    const model = buildSearchEntries({
      query: '',
      symbols: feeds,
      recent: [],
      current: 'mt5-second:XAUUSD',
    });

    expect(names(model.flat)).toEqual(['mt5-second:XAUUSD', 'mt5-ftmo:XAUUSD']);
  });
});
