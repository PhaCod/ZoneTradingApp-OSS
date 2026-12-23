import { describe, expect, it } from 'vitest';

import {
  sortedSources,
  symbolCode,
  symbolProvider,
  switchSymbolSource,
} from '../../../src/features/copy-trading/model/dataSource.ts';

describe('broker source grouping', () => {
  it('parses namespaced market symbol providers and codes', () => {
    expect(symbolProvider('binance:BTCUSDT')).toBe('binance');
    expect(symbolCode('mt5-one:XAUUSD')).toBe('XAUUSD');
  });

  it('deduplicates accounts on the same server and switches through every alias', () => {
    const sources = sortedSources([
      {
        id: 'one',
        providerId: 'mt5-one',
        name: 'Broker Demo',
        server: 'Broker-Demo',
        connected: false,
        default: false,
      },
      {
        id: 'two',
        providerId: 'mt5-two',
        name: 'Broker Demo',
        server: 'broker-demo',
        connected: true,
        default: true,
      },
    ]);

    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({
      providerId: 'mt5-two',
      providerIds: ['mt5-one', 'mt5-two'],
      connected: true,
      default: true,
    });
    expect(
      switchSymbolSource('XAUUSD', sources[0]!.providerIds!, [
        { id: 'mt5-one:XAUUSD', name: 'XAUUSD', source: 'mt5-one' },
        { id: 'mt5-two:XAUUSDm', name: 'XAUUSDm', source: 'mt5-two' },
      ]),
    ).toBe('mt5-one:XAUUSD');
  });
});
