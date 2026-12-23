import { useCallback, useSyncExternalStore } from 'react';
import { terminalStorage } from '../../integration/storage.ts';

type FootprintRuntime = {
  description: string;
  status: string;
  needsFit: boolean;
  canRetry: boolean;
  fit: (() => void) | null;
  retry: (() => void) | null;
};
type FootprintState = FootprintRuntime & { rowTicks: number };
const states = new Map<string, FootprintState>();
const listeners = new Map<string, Set<() => void>>();
const owners = new Map<string, symbol>();
const blank: FootprintRuntime = {
  description: '',
  status: '',
  needsFit: false,
  canRetry: false,
  fit: null,
  retry: null,
};

function state(scope: string): FootprintState {
  let value = states.get(scope);
  if (!value) {
    const saved =
      typeof terminalStorage === 'undefined'
        ? 0
        : Number(terminalStorage.getItem(`footprint-row-ticks:${scope}`));
    value = {
      ...blank,
      rowTicks: Number.isFinite(saved)
        ? Math.max(0, Math.min(100000, Math.round(saved)))
        : 0,
    };
    states.set(scope, value);
  }

  return value;
}

function patch(scope: string, values: Partial<FootprintState>) {
  const old = state(scope);
  if (
    Object.entries(values).every(
      ([key, value]) => old[key as keyof FootprintState] === value,
    )
  ) {
    return;
  }
  states.set(scope, { ...old, ...values });
  for (const notify of listeners.get(scope) ?? []) {
    notify();
  }
}

function subscribe(scope: string, notify: () => void) {
  const set = listeners.get(scope) ?? new Set();
  set.add(notify);
  listeners.set(scope, set);

  return () => {
    set.delete(notify);
    if (!set.size) {
      listeners.delete(scope);
    }
  };
}

export function useFootprintState(scope: string) {
  const listen = useCallback((notify: () => void) => subscribe(scope, notify), [scope]);

  return useSyncExternalStore(
    listen,
    () => state(scope),
    () => state(scope),
  );
}
export function useFootprintRows(scope: string) {
  const listen = useCallback((notify: () => void) => subscribe(scope, notify), [scope]);

  return useSyncExternalStore(
    listen,
    () => state(scope).rowTicks,
    () => state(scope).rowTicks,
  );
}
export function setFootprintRows(scope: string, rowTicks: number) {
  if (!Number.isFinite(rowTicks)) {
    return;
  }
  const next = Math.max(0, Math.min(100000, Math.round(rowTicks)));
  terminalStorage.setItem(`footprint-row-ticks:${scope}`, String(next));
  patch(scope, { rowTicks: next });
}
export function publishFootprintStatus(
  scope: string,
  values: Pick<FootprintRuntime, 'description' | 'status' | 'needsFit' | 'canRetry'>,
) {
  patch(scope, values);
}
export function bindFootprintActions(scope: string, fit: () => void, retry: () => void) {
  const owner = Symbol(scope);
  owners.set(scope, owner);
  patch(scope, { fit, retry });

  return () => {
    if (owners.get(scope) === owner) {
      owners.delete(scope);
      patch(scope, blank);
    }
  };
}

/** Recorded-depth availability of mounted Footprint charts, for honest legends. */
export type LiquidityStatus = {
  symbol: string;
  available: boolean | null;
  retentionDays: number;
};
let liquidityStatuses: readonly (LiquidityStatus & { scope: string })[] = [];
const liquidityListeners = new Set<() => void>();

export function publishLiquidityStatus(scope: string, status: LiquidityStatus | null) {
  const old = liquidityStatuses.find((entry) => entry.scope === scope);
  if (
    old?.symbol === status?.symbol &&
    old?.available === status?.available &&
    old?.retentionDays === status?.retentionDays
  ) {
    return;
  }
  const rest = liquidityStatuses.filter((entry) => entry.scope !== scope);
  liquidityStatuses = status ? [...rest, { ...status, scope }] : rest;
  for (const notify of liquidityListeners) {
    notify();
  }
}

function subscribeLiquidity(notify: () => void) {
  liquidityListeners.add(notify);

  return () => {
    liquidityListeners.delete(notify);
  };
}

export function useLiquidityStatuses() {
  return useSyncExternalStore(
    subscribeLiquidity,
    () => liquidityStatuses,
    () => liquidityStatuses,
  );
}
