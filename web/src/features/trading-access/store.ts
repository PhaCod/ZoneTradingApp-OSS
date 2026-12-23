import { useSyncExternalStore } from 'react';

export interface TradingAccess {
  mode: 'paper' | 'live';
  liveAllowed: boolean;
}
let value: TradingAccess = { mode: 'paper', liveAllowed: false };
const listeners = new Set<() => void>();

export function setTradingAccess(next: TradingAccess) {
  if (next.mode === value.mode && next.liveAllowed === value.liveAllowed) {
    return;
  }
  value = next;
  for (const listener of listeners) {
    listener();
  }
}

export function useTradingAccess() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    () => value,
  );
}
