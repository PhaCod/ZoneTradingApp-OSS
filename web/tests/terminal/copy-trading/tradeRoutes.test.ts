import { describe, expect, it } from 'vitest';

import { resolveTradeSymbol } from '../../../src/features/copy-trading/model/tradeRoutes.ts';
import type { TradeRoute } from '../../../src/features/copy-trading/types.ts';

const route = (rules: TradeRoute['rules']): TradeRoute => ({
  sourceId: 'mt5-demo',
  targetInstanceId: 'ftmo',
  rules,
});

describe('trade symbol routes', () => {
  it('does not treat an empty route as an implicit symbol connection', () => {
    expect(
      resolveTradeSymbol(
        [route({ pairs: {}, prefix: '', suffix: '' })],
        'ftmo',
        'mt5-demo:XAUUSD',
      ),
    ).toBeNull();
  });

  it('resolves explicit pairs and keeps configured affix routes working', () => {
    expect(
      resolveTradeSymbol(
        [route({ pairs: { XAUUSD: 'XAUUSDm' }, prefix: '', suffix: '' })],
        'ftmo',
        'mt5-demo:XAUUSD',
      ),
    ).toBe('XAUUSDm');
    expect(
      resolveTradeSymbol(
        [route({ pairs: {}, prefix: '', suffix: 'm' })],
        'ftmo',
        'mt5-demo:XAUUSD',
      ),
    ).toBe('XAUUSDm');
  });
});
