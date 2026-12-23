import { getAuthAccess } from '../copy-trading/api.ts';
import type { AuthAccess } from '../copy-trading/types.ts';
import { getSymbols } from '../market-data/api.ts';
import { isMt5ChartSource } from '../market-data/source.ts';
import { AUTO_SYMBOL_EXTENSION, changePaneSymbol } from './model.ts';
import type { WorkspaceCollection } from './types.ts';

let pending: Promise<AuthAccess | null> | null = null;

/** One shared `/api/auth/access` read for the guest page; failures retry later. */
export function loadGuestAccess(): Promise<AuthAccess | null> {
  pending ??= getAuthAccess().catch(() => {
    pending = null;

    return null;
  });

  return pending;
}

/** The free exchange symbol for guests that may read no MT5 terminal. */
export function freeDefaultSymbol(access: AuthAccess | null): string | null {
  return access?.mt5Data === false && access.defaultSymbol ? access.defaultSymbol : null;
}

/** Preferred first chart; bare ids belong to the default MT5 source. */
export const PREFERRED_DEFAULT_SYMBOL = 'XAUUSD';
/** Free exchange data used when the MT5 source has no XAUUSD. */
export const FREE_FALLBACK_SYMBOL = 'binance-futures:XAUUSDT';

/**
 * Symbol for new charts: XAUUSD when the default MT5 source lists it, otherwise
 * the free Binance gold contract. `null` when the symbol list cannot be read
 * (keep the current default rather than guess).
 */
export async function resolveDefaultSymbol(
  access: AuthAccess | null,
  signal: AbortSignal,
  loadSymbols: typeof getSymbols = getSymbols,
): Promise<string | null> {
  const free = freeDefaultSymbol(access);
  if (free) {
    return free;
  }
  if (access?.mt5Data === false) {
    return FREE_FALLBACK_SYMBOL;
  }
  try {
    const symbols = await loadSymbols(signal);

    return symbols.some((symbol) => symbol.id === PREFERRED_DEFAULT_SYMBOL)
      ? PREFERRED_DEFAULT_SYMBOL
      : FREE_FALLBACK_SYMBOL;
  } catch {
    return null;
  }
}

/**
 * Panes still showing the symbol they received by default move to `symbol`;
 * symbols the user picked are never touched. Unchanged input is returned as is.
 */
export function withDefaultSymbol(
  collection: WorkspaceCollection,
  symbol: string,
): WorkspaceCollection {
  let changed = false;
  const items = collection.items.map((item) => {
    const panes = item.document.layout.panes;
    const stale = (pane: (typeof panes)[number]) => {
      const auto = pane.extensions?.[AUTO_SYMBOL_EXTENSION];

      return typeof auto === 'string' && auto === pane.symbol && auto !== symbol;
    };
    if (!panes.some(stale)) {
      return item;
    }
    changed = true;

    return {
      ...item,
      dirty: true,
      document: {
        ...item.document,
        layout: {
          ...item.document.layout,
          panes: panes.map((pane) =>
            stale(pane)
              ? {
                  ...changePaneSymbol(pane, symbol),
                  extensions: { ...pane.extensions, [AUTO_SYMBOL_EXTENSION]: symbol },
                }
              : pane,
          ),
        },
      },
    };
  });

  return changed ? { ...collection, items } : collection;
}

/**
 * Such guests cannot load any MT5 chart, so MT5 panes switch to the free
 * symbol; drawings stay in the pane's per-symbol sets. Unchanged input is
 * returned as is.
 */
export function withoutMt5Panes(
  collection: WorkspaceCollection,
  symbol: string,
): WorkspaceCollection {
  let changed = false;
  const items = collection.items.map((item) => {
    const panes = item.document.layout.panes;
    if (!panes.some((pane) => isMt5ChartSource(pane.symbol))) {
      return item;
    }
    changed = true;

    return {
      ...item,
      dirty: true,
      document: {
        ...item.document,
        layout: {
          ...item.document.layout,
          panes: panes.map((pane) =>
            isMt5ChartSource(pane.symbol) ? changePaneSymbol(pane, symbol) : pane,
          ),
        },
      },
    };
  });

  return changed ? { ...collection, items } : collection;
}

export function resetGuestAccessForTests() {
  pending = null;
}
