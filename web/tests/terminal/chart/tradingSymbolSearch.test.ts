import { describe, expect, it } from 'vitest';

import { searchSymbols } from '../../../src/features/terminal/pages/trading/symbol-search-dialog/helpers.ts';

describe('trading symbol search filters', () => {
  it('filters by all aliases in a broker group and by category', () => {
    const symbols = [
      {
        id: 'mt5-a:XAUUSD',
        source: 'mt5-a',
        server: 'Broker-Demo',
        name: 'XAUUSD',
        category: 'Forex',
      },
      {
        id: 'mt5-b:XAUUSDm',
        source: 'mt5-b',
        server: 'broker-demo',
        name: 'XAUUSDm',
        category: 'forex',
      },
      {
        id: 'mt5-c:US30',
        source: 'mt5-c',
        server: 'Other-Demo',
        name: 'US30',
        category: 'Indices',
      },
    ];

    expect(
      searchSymbols(symbols, '', ['mt5-a', 'mt5-b'], 'forex').map((item) => item.id),
    ).toEqual(['mt5-a:XAUUSD', 'mt5-b:XAUUSDm']);
  });
});
