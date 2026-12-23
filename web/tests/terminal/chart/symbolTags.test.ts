import { describe, expect, it } from 'vitest';

import {
  marketTagOptions,
  matchesMarketTags,
  symbolTags,
} from '../../../src/features/market-data/symbolTags.ts';
import {
  freeDefaultSymbol,
  withoutMt5Panes,
} from '../../../src/features/workspaces/guestMarketAccess.ts';
import { createWorkspace } from '../../../src/features/workspaces/model.ts';

const gold = {
  id: 'binance-futures:XAUUSDT',
  name: 'XAUUSDT',
  category: 'METALS',
  source: 'binance-futures',
  market: 'perpetual',
  tags: ['perpetual', 'TradFi'],
};
const btc = {
  id: 'binance:BTCUSDT',
  name: 'BTCUSDT',
  category: 'CRYPTO',
  source: 'binance',
  market: 'spot',
  tags: ['spot'],
};
const mt5 = { id: 'EURUSD', name: 'EURUSD', category: 'OTHER', source: 'mt5' };

describe('market symbol tags', () => {
  it('derives class, instrument and sector tags', () => {
    expect(symbolTags(gold)).toEqual(['metals', 'perpetual', 'sector:TradFi']);
    expect(symbolTags(btc)).toEqual(['crypto', 'spot']);
    // Broker folders vary: the name decides when the category says nothing.
    expect(symbolTags(mt5)).toEqual(['forex', 'cfd']);
  });

  it('combines selected tags with AND and lists counted options', () => {
    expect(matchesMarketTags(gold, ['metals', 'perpetual'])).toBe(true);
    expect(matchesMarketTags(btc, ['metals'])).toBe(false);
    const options = marketTagOptions([gold, btc, mt5]);
    expect(options.map((option) => option.id)).toEqual([
      'metals',
      'forex',
      'crypto',
      'cfd',
      'spot',
      'perpetual',
    ]);
    expect(options[0]).toMatchObject({ labelKey: 'marketTagMetals', count: 1 });
  });
});

describe('guests without MT5 data', () => {
  it('opens the free exchange symbol instead of MT5 panes', () => {
    expect(freeDefaultSymbol({ authenticated: false, mt5Data: true })).toBeNull();
    const symbol = freeDefaultSymbol({
      authenticated: false,
      mt5Data: false,
      defaultSymbol: 'binance-futures:XAUUSDT',
    });
    expect(symbol).toBe('binance-futures:XAUUSDT');
    const record = createWorkspace('Guest');
    const collection = { activeId: record.id, openIds: [record.id], items: [record] };
    const next = withoutMt5Panes(collection, symbol!);
    expect(next.items[0]!.document.layout.panes[0]!.symbol).toBe(symbol);
    expect(next.items[0]!.dirty).toBe(true);
    expect(withoutMt5Panes(next, symbol!)).toBe(next);
  });
});
