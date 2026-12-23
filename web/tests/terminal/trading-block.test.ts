import { describe, expect, it } from 'vitest';

import { tradingBlockKey } from '../../src/features/copy-trading/model/legs.ts';

describe('tradingBlockKey', () => {
  it('maps every Core trading-permission reason to its localized key', () => {
    expect(tradingBlockKey('Algorithmic trading is disabled for this account.')).toBe(
      'tradingBlockAlgoAccount',
    );
    expect(tradingBlockKey('Enable Algo Trading in the MT5 terminal.')).toBe(
      'tradingBlockAlgoTerminal',
    );
    expect(
      tradingBlockKey(
        'Allow external Python trading in MT5: Tools → Options → Expert Advisors.',
      ),
    ).toBe('tradingBlockPythonApi');
    expect(
      tradingBlockKey(
        'Enable trading and external Python trading in the connected MT5 terminal.',
      ),
    ).toBe('tradingBlockGeneric');
  });

  it('leaves other messages untouched', () => {
    expect(tradingBlockKey('Invalid volume')).toBeNull();
    expect(tradingBlockKey(null)).toBeNull();
  });
});
