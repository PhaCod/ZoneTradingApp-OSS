import { useEffect, useState } from 'react';
import { useAuthStore } from '../services/store/store.tsx';
import {
  getSymbolPriceOffset,
  SYMBOL_PRICE_OFFSETS_EVENT,
} from '../services/symbolPriceOffsets.ts';
import { getTraderPrefsStorageKey } from './useTraderPreferences.ts';

/** Storage is read on settings changes, never as prices stream in. */
export function useSymbolPriceOffset(symbol: string): number {
  const userId = useAuthStore((state) => state.user?.id);
  const [saved, setSaved] = useState(() => ({
    symbol,
    userId,
    offset: getSymbolPriceOffset(symbol, userId),
  }));
  useEffect(() => {
    const refresh = () => {
      const offset = getSymbolPriceOffset(symbol, userId);
      setSaved((previous) =>
        previous.symbol === symbol &&
        previous.userId === userId &&
        previous.offset === offset
          ? previous
          : { symbol, userId, offset },
      );
    };
    refresh();
    const storage = (event: StorageEvent) => {
      if (
        event.key == null ||
        event.key === getTraderPrefsStorageKey(userId) ||
        ((!userId || userId === 'demo-user') && event.key === 'trader_prefs')
      ) {
        refresh();
      }
    };
    window.addEventListener(SYMBOL_PRICE_OFFSETS_EVENT, refresh);
    window.addEventListener('chart-preferences-updated', refresh);
    window.addEventListener('storage', storage);

    return () => {
      window.removeEventListener(SYMBOL_PRICE_OFFSETS_EVENT, refresh);
      window.removeEventListener('chart-preferences-updated', refresh);
      window.removeEventListener('storage', storage);
    };
  }, [symbol, userId]);

  // A different symbol must never render one frame with the previous offset.
  return saved.symbol === symbol && saved.userId === userId
    ? saved.offset
    : getSymbolPriceOffset(symbol, userId);
}
