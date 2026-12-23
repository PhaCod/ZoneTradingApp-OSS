import { readTraderPrefs, writeTraderPrefs } from '../hooks/useTraderPreferences.ts';
import { api } from './api.ts';
import { useAuthStore } from './store/store.tsx';
import { toast } from './toast.ts';
import { hasCloudSession, markAccountSyncPending } from './userSync.ts';

export const SYMBOL_PRICE_OFFSETS_KEY = 'symbolPriceOffsets';
export const SYMBOL_PRICE_OFFSETS_EVENT = 'symbol-price-offsets-updated';

export function parsePriceOffset(value: string): number | null {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) {
    return null;
  }
  const offset = Number(value);

  return Number.isFinite(offset) ? offset : null;
}

function decodeOffsets(raw: string | undefined): Record<string, number> {
  if (!raw) {
    return {};
  }
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Saved price offsets are invalid.');
  }

  return Object.fromEntries(
    Object.entries(parsed).filter(
      ([, value]) => typeof value === 'number' && Number.isFinite(value),
    ),
  );
}

export function getSymbolPriceOffset(
  symbol: string,
  userId: string | null | undefined = useAuthStore.getState().user?.id,
): number {
  try {
    const offsets = decodeOffsets(readTraderPrefs(userId)[SYMBOL_PRICE_OFFSETS_KEY]);
    const key = symbol.trim().toUpperCase();

    return Object.hasOwn(offsets, key) ? offsets[key]! : 0;
  } catch {
    return 0;
  }
}

/** Called only on Apply/reset, never on the tick or candle path. */
export function saveSymbolPriceOffset(symbol: string, offset: number): void {
  const key = symbol.trim().toUpperCase();
  if (!key || !Number.isFinite(offset)) {
    throw new Error('Enter a valid symbol and price offset.');
  }
  const userId = useAuthStore.getState().user?.id;
  const current = readTraderPrefs(userId);
  // Refuse to overwrite corrupt settings so other symbols are not lost.
  const offsets = decodeOffsets(current[SYMBOL_PRICE_OFFSETS_KEY]);
  if (offset === 0) {
    delete offsets[key];
  } else {
    Object.defineProperty(offsets, key, {
      value: offset,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  const next = { ...current, [SYMBOL_PRICE_OFFSETS_KEY]: JSON.stringify(offsets) };
  writeTraderPrefs(next, userId);
  window.dispatchEvent(new Event(SYMBOL_PRICE_OFFSETS_EVENT));
  if (hasCloudSession()) {
    void api.savePreferences(next).catch((error: unknown) => {
      markAccountSyncPending();
      console.error('Could not sync symbol price offsets.', error);
      toast.error(
        'Price offset',
        'Saved on this device, but could not sync to your account.',
      );
    });
  }
}
