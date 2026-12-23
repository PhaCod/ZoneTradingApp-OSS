/**
 * Chart quick orders (right-click menu and the price-scale "+" button).
 *
 * The chart never sends orders itself: it hands a pending order to the order
 * ticket of the right panel, which applies its own lot size and one-click
 * setting (review dialog when one-click is off) and its account/route checks.
 * When no ticket for the symbol is open, the panel opener shows it and the
 * request waits briefly for that ticket to mount.
 */

export type QuickOrderSide = 'BUY' | 'SELL';
export type QuickOrderKind = 'LIMIT' | 'STOP';

export interface QuickOrderRequest {
  symbol: string;
  /** Optional explicit market data source (e.g. 'binance', 'vn-stock', 'okx', 'bybit'). */
  source?: string;
  side: QuickOrderSide;
  kind: QuickOrderKind;
  /** Broker price (chart price without the display offset). */
  price: number;
}

export interface QuickOrderTicket {
  place: (request: QuickOrderRequest) => Promise<void>;
  /** Current ticket settings, read when a menu opens. */
  settings: () => { quantity: string; oneClick: boolean };
}

const PREFIXED_SYMBOL = /^([a-z][a-z0-9-]{1,23}):(.+)$/;
const QUEUE_MS = 8_000;
const tickets = new Map<string, QuickOrderTicket[]>();
let opener: (() => void) | null = null;
let queued: { request: QuickOrderRequest; at: number; done: QueuedDone } | null = null;
type QueuedDone = (error?: unknown) => void;

/** Normalize a quick-order symbol so non-MT5 sources always keep their `<source>:<code>` key. */
export function normalizeQuickOrderSymbol(symbol: string, source?: string): string {
  const trimmed = symbol.trim();
  if (!trimmed || PREFIXED_SYMBOL.test(trimmed)) {
    return trimmed;
  }
  const normalizedSource = source?.trim().toLowerCase();
  if (normalizedSource && normalizedSource !== 'mt5') {
    return `${normalizedSource}:${trimmed}`;
  }

  return trimmed;
}

/** Extract the explicit or prefixed market source for a quick-order symbol, if non-MT5. */
export function quickOrderSource(symbol: string, source?: string): string | undefined {
  const explicit = source?.trim().toLowerCase();
  if (explicit && explicit !== 'mt5') {
    return explicit;
  }
  const match = PREFIXED_SYMBOL.exec(symbol.trim());
  if (match?.[1] && match[1] !== 'mt5') {
    return match[1];
  }

  return undefined;
}

/** A resting buy below the ask is a limit; above it, a breakout stop. */
export function buyOrderKind(price: number, ask: number): QuickOrderKind {
  return price <= ask ? 'LIMIT' : 'STOP';
}

/** A resting sell above the bid is a limit; below it, a breakdown stop. */
export function sellOrderKind(price: number, bid: number): QuickOrderKind {
  return price >= bid ? 'LIMIT' : 'STOP';
}

export function quickOrderTicket(
  symbol: string,
  source?: string,
): QuickOrderTicket | undefined {
  const key = normalizeQuickOrderSymbol(symbol, source);
  const list = tickets.get(key) ?? (key !== symbol ? tickets.get(symbol) : undefined);

  return list?.[list.length - 1];
}

/** Called by the order ticket while it is mounted. */
export function registerQuickOrderTicket(
  symbol: string,
  ticket: QuickOrderTicket,
  source?: string,
) {
  const key = normalizeQuickOrderSymbol(symbol, source);
  tickets.set(key, [...(tickets.get(key) ?? []), ticket]);
  if (
    queued &&
    normalizeQuickOrderSymbol(queued.request.symbol, queued.request.source) === key
  ) {
    const { request, at, done } = queued;
    queued = null;
    if (Date.now() - at <= QUEUE_MS) {
      // Let the freshly mounted ticket finish its first render first.
      setTimeout(() => {
        ticket.place(request).then(() => done(), done);
      }, 0);
    } else {
      done(new Error('The order panel opened too late. Choose the order again.'));
    }
  }

  return () => {
    const rest = (tickets.get(key) ?? []).filter((item) => item !== ticket);
    if (rest.length) {
      tickets.set(key, rest);
    } else {
      tickets.delete(key);
    }
  };
}

/** The trading page registers how to show its order ticket. */
export function setQuickOrderPanelOpener(open: (() => void) | null) {
  opener = open;

  return () => {
    if (opener === open) {
      opener = null;
    }
  };
}

export function placeQuickOrder(request: QuickOrderRequest): Promise<void> {
  const normalizedSymbol = normalizeQuickOrderSymbol(request.symbol, request.source);
  const resolvedSource = quickOrderSource(normalizedSymbol, request.source);
  const normalizedRequest: QuickOrderRequest =
    normalizedSymbol === request.symbol &&
    (request.source === undefined || request.source === resolvedSource)
      ? request
      : {
          ...request,
          symbol: normalizedSymbol,
          ...(resolvedSource ? { source: resolvedSource } : {}),
        };
  const ticket = quickOrderTicket(normalizedSymbol, resolvedSource);
  if (ticket) {
    return ticket.place(normalizedRequest);
  }
  if (!opener) {
    return Promise.reject(new Error('Open the order panel to place orders.'));
  }

  return new Promise<void>((resolve, reject) => {
    queued?.done(new Error('Order replaced by a newer chart order.'));
    const entry = {
      request: normalizedRequest,
      at: Date.now(),
      done: (error?: unknown) => (error === undefined ? resolve() : reject(error)),
    };
    queued = entry;
    opener?.();
    setTimeout(() => {
      if (queued === entry) {
        queued = null;
        entry.done(new Error('The order panel shows another symbol.'));
      }
    }, QUEUE_MS);
  });
}

/** Test helper. */
export function resetQuickOrders() {
  tickets.clear();
  opener = null;
  queued = null;
}
