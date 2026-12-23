import { storage as localStorage } from '../../terminal-storage.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useSymbolPriceOffset } from '../../../src/features/terminal/hooks/useSymbolPriceOffset.ts';
import {
  getSymbolPriceOffset,
  parsePriceOffset,
  saveSymbolPriceOffset,
  SYMBOL_PRICE_OFFSETS_KEY,
} from '../../../src/features/terminal/services/symbolPriceOffsets.ts';

const auth = vi.hoisted(() => ({ user: null as { id: string } | null }));
vi.mock('../../../src/features/terminal/services/store/store.tsx', () => ({
  useAuthStore: Object.assign((select: (state: typeof auth) => unknown) => select(auth), {
    getState: () => auth,
  }),
}));
vi.mock('../../../src/features/terminal/services/api.ts', () => ({
  api: { savePreferences: vi.fn().mockResolvedValue(null) },
}));
vi.mock('../../../src/features/terminal/services/userSync.ts', () => ({
  hasCloudSession: () => false,
  markAccountSyncPending: vi.fn(),
}));

beforeEach(() => {
  localStorage.clear();
  auth.user = null;
});

describe('symbol price offsets', () => {
  it('persists positive and negative offsets independently, preserves other preferences and resets only one symbol', () => {
    localStorage.setItem('trader_prefs', JSON.stringify({ timeZone: 'Asia/Bangkok' }));
    saveSymbolPriceOffset('usstec', 25.25);
    saveSymbolPriceOffset('XAUUSD', -1.5);
    expect(getSymbolPriceOffset('USSTEC')).toBe(25.25);
    expect(getSymbolPriceOffset('XAUUSD')).toBe(-1.5);
    expect(getSymbolPriceOffset('USSTEC.cash')).toBe(0);
    saveSymbolPriceOffset('USSTEC', 0);
    expect(getSymbolPriceOffset('USSTEC')).toBe(0);
    expect(getSymbolPriceOffset('XAUUSD')).toBe(-1.5);
    expect(JSON.parse(localStorage.getItem('trader_prefs')!).timeZone).toBe(
      'Asia/Bangkok',
    );
  });

  it('validates signed decimals and refuses to overwrite malformed saved settings', () => {
    expect(['+25', '-12.5', '.25', ' 0 '].map(parsePriceOffset)).toEqual([
      25, -12.5, 0.25, 0,
    ]);
    for (const value of ['', '+', 'NaN', 'Infinity', '25oops', '1,000', '0x10']) {
      expect(parsePriceOffset(value)).toBeNull();
    }
    expect(() => saveSymbolPriceOffset('USSTEC', Infinity)).toThrow();
    const original = JSON.stringify({
      [SYMBOL_PRICE_OFFSETS_KEY]: 'broken',
      another: 'kept',
    });
    localStorage.setItem('trader_prefs', original);
    expect(getSymbolPriceOffset('USSTEC')).toBe(0);
    expect(() => saveSymbolPriceOffset('USSTEC', 5)).toThrow();
    expect(localStorage.getItem('trader_prefs')).toBe(original);
  });

  it('updates all panes for the symbol, never leaks on symbol/user changes and avoids storage reads on rerenders', () => {
    const a = renderHook(({ symbol }) => useSymbolPriceOffset(symbol), {
      initialProps: { symbol: 'USSTEC' },
    });
    const b = renderHook(() => useSymbolPriceOffset('USSTEC'));
    act(() => saveSymbolPriceOffset('USSTEC', -40));
    expect(a.result.current).toBe(-40);
    expect(b.result.current).toBe(-40);
    const reads = vi.spyOn(Storage.prototype, 'getItem');
    for (let i = 0; i < 100; i++) {
      a.rerender({ symbol: 'USSTEC' });
    }
    expect(reads).not.toHaveBeenCalled();
    reads.mockRestore();
    a.rerender({ symbol: 'XAUUSD' });
    expect(a.result.current).toBe(0);
    a.rerender({ symbol: 'USSTEC' });
    expect(a.result.current).toBe(-40);
    auth.user = { id: 'other-user' };
    a.rerender({ symbol: 'USSTEC' });
    expect(a.result.current).toBe(0);
    act(() => saveSymbolPriceOffset('USSTEC', 10));
    expect(a.result.current).toBe(10);
    expect(getSymbolPriceOffset('USSTEC', null)).toBe(-40);
  });
});
