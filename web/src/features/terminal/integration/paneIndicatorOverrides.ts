import { INDICATOR_REGISTRY, type IndicatorType } from '../lib/indicators.ts';
import { terminalStorage } from './storage.ts';

/** Pane edits override a preset's legacy flags without changing the saved preset. */
function key(paneId: string, symbol: string, timeframe: string) {
  return `zonetrading:pane-indicator-override:${JSON.stringify([paneId, symbol, timeframe])}`;
}

export function paneIndicatorOverride(
  paneId: string | undefined,
  symbol: string,
  timeframe: string,
  values?: Record<string, string>,
): IndicatorType[] | undefined {
  if (!paneId) {
    return undefined;
  }
  const storageKey = key(paneId, symbol, timeframe);
  const raw = values ? values[storageKey] : terminalStorage.getItem(storageKey);
  if (raw == null) {
    return undefined;
  }
  try {
    const names: unknown = JSON.parse(raw);

    return Array.isArray(names) &&
      names.every((name) => INDICATOR_REGISTRY.some((item) => item.type === name))
      ? (names as IndicatorType[])
      : undefined;
  } catch {
    return undefined;
  }
}

export function setPaneIndicatorOverride(
  paneId: string | undefined,
  symbol: string,
  timeframe: string,
  names: readonly string[] | undefined,
) {
  if (!paneId) {
    return;
  }
  const storageKey = key(paneId, symbol, timeframe);
  if (names === undefined) {
    terminalStorage.removeItem(storageKey);
  } else {
    terminalStorage.setItem(storageKey, JSON.stringify(names));
  }
}
