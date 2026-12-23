import type { DrawingLine, DrawingMutation, DrawingRecord } from './model.ts';
import { canonical, rebaseDrawings } from './model.ts';

export const ACCOUNT_DRAWINGS_EVENT = 'zonetrading:account-drawings-changed';
export const DRAWING_INVALIDATION_KEY = 'zonetrading.account-drawings.updated';
export type DrawingSyncState = 'loading' | 'saving' | 'saved' | 'offline' | 'conflict';
export interface ServerSymbolDrawingIdentity {
  server: string;
  symbol: string;
  legacySymbols: string[];
}
export interface DrawingEntry {
  owner: string;
  symbol: string;
  identity?: ServerSymbolDrawingIdentity;
  base: DrawingRecord | null;
  view: DrawingLine[];
  previous: DrawingLine[];
  pending: DrawingMutation[];
  inflight: DrawingMutation[];
  loaded: boolean;
  watchers: number;
  state: DrawingSyncState;
  error: string;
  loading?: Promise<void>;
  saving?: Promise<void>;
}

const entries = new Map<string, DrawingEntry>();
const listeners = new Set<() => void>();
let revision = 0;
const clientId = (() => {
  try {
    const existing = sessionStorage.getItem('zonetrading.drawing-client');
    const value = existing || crypto.randomUUID();
    sessionStorage.setItem('zonetrading.drawing-client', value);

    return value;
  } catch {
    return crypto.randomUUID();
  }
})();
const identity = (owner: string, symbol: string) => JSON.stringify([owner, symbol]);
const cacheKey = (entry: Pick<DrawingEntry, 'owner' | 'symbol'>) =>
  `zonetrading.drawings.cache.${identity(entry.owner, entry.symbol)}`;
const draftKey = (entry: Pick<DrawingEntry, 'owner' | 'symbol'>) =>
  `zonetrading.drawings.draft.${clientId}.${identity(entry.owner, entry.symbol)}`;

export function validRecord(value: unknown): value is DrawingRecord {
  const record = value as DrawingRecord | null;

  return (
    !!record &&
    Number.isInteger(record.revision) &&
    record.revision >= 1 &&
    record.document?.version === 1 &&
    Array.isArray(record.document.drawings) &&
    record.document.drawings.every((drawing) => typeof drawing?.id === 'string')
  );
}

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

function validMutations(value: unknown): DrawingMutation[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter(
    (item): item is DrawingMutation =>
      typeof item?.id === 'string' &&
      (item.before === null || typeof item.before?.id === 'string') &&
      (item.after === null || typeof item.after?.id === 'string'),
  );
}

function migrateAliasPending(
  owner: string,
  symbol: string,
  serverIdentity: ServerSymbolDrawingIdentity,
  pending: DrawingMutation[],
): { pending: DrawingMutation[]; changed: boolean; markers: string[] } {
  let changed = false;
  const markers: string[] = [];
  for (const alias of serverIdentity.legacySymbols) {
    if (alias === symbol) {
      continue;
    }
    const marker = `zonetrading.drawings.alias-migration.${identity(owner, symbol)}.${encodeURIComponent(alias)}`;
    try {
      if (localStorage.getItem(marker) === '1') {
        continue;
      }
    } catch {
      // The draft remains available under its original alias if storage is blocked.
    }
    const sourceEntry = entries.get(identity(owner, alias));
    const sourceDraft = read(draftKey({ owner, symbol: alias })) as {
      pending?: unknown;
    } | null;
    const mutations = sourceEntry?.pending ?? validMutations(sourceDraft?.pending);
    for (const mutation of mutations) {
      if (pending.some((existing) => canonical(existing) === canonical(mutation))) {
        continue;
      }
      pending.push(structuredClone(mutation));
      changed = true;
    }
    markers.push(marker);
  }

  return { pending, changed, markers };
}

function markAliasPendingMigration(markers: string[]) {
  for (const marker of markers) {
    try {
      localStorage.setItem(marker, '1');
    } catch {
      // The copied pending edits remain persisted in the canonical draft.
    }
  }
}

export function drawingEntry(
  owner: string,
  symbol: string,
  seed: DrawingLine[] = [],
  serverIdentity?: ServerSymbolDrawingIdentity,
): DrawingEntry {
  const key = identity(owner, symbol);
  const existing = entries.get(key);
  if (existing) {
    if (serverIdentity) {
      existing.identity = {
        server: serverIdentity.server,
        symbol: serverIdentity.symbol,
        legacySymbols: [
          ...new Set([
            ...(existing.identity?.legacySymbols ?? []),
            ...serverIdentity.legacySymbols,
          ]),
        ].sort(),
      };
      const migrated = migrateAliasPending(
        owner,
        symbol,
        existing.identity,
        existing.pending,
      );
      if (migrated.changed) {
        existing.pending = migrated.pending;
        projectDrawingView(existing);
      }
      const canMarkMigrated =
        migrated.markers.length === 0 || persistDrawingEntry(existing);
      if (canMarkMigrated) {
        markAliasPendingMigration(migrated.markers);
      }
    }

    return existing;
  }
  const cached = read(cacheKey({ owner, symbol }));
  const draft = read(draftKey({ owner, symbol })) as {
    base?: DrawingRecord;
    pending?: DrawingMutation[];
  } | null;
  const base = validRecord(draft?.base)
    ? draft.base
    : validRecord(cached)
      ? cached
      : null;
  let pending = validMutations(draft?.pending);
  let pendingMigration: ReturnType<typeof migrateAliasPending> | undefined;
  if (serverIdentity) {
    pendingMigration = migrateAliasPending(owner, symbol, serverIdentity, pending);
    pending = pendingMigration.pending;
  }
  const view = structuredClone(base?.document.drawings ?? seed);
  const entry: DrawingEntry = {
    owner,
    symbol,
    ...(serverIdentity
      ? {
          identity: {
            server: serverIdentity.server,
            symbol: serverIdentity.symbol,
            legacySymbols: [...new Set(serverIdentity.legacySymbols)].sort(),
          },
        }
      : {}),
    base,
    view,
    previous: view,
    pending,
    inflight: [],
    loaded: false,
    watchers: 0,
    state: 'loading',
    error: '',
  };
  entries.set(key, entry);
  projectDrawingView(entry, false);
  const canMarkMigrated = !pendingMigration?.markers.length || persistDrawingEntry(entry);
  if (pendingMigration && canMarkMigrated) {
    markAliasPendingMigration(pendingMigration.markers);
  }

  return entry;
}

export function accountDrawingEntries(owner: string) {
  return [...entries.values()].filter((entry) => entry.owner === owner);
}

export function persistDrawingEntry(entry: DrawingEntry): boolean {
  try {
    if (entry.base) {
      localStorage.setItem(cacheKey(entry), JSON.stringify(entry.base));
    }
    if (entry.pending.length) {
      localStorage.setItem(
        draftKey(entry),
        JSON.stringify({ base: entry.base, pending: entry.pending }),
      );
    } else {
      localStorage.removeItem(draftKey(entry));
    }

    return true;
  } catch {
    return false;
  }
}

export function notifyDrawingEntry(entry: DrawingEntry, viewChanged = false) {
  revision++;
  for (const listener of listeners) {
    listener();
  }
  if (viewChanged) {
    window.dispatchEvent(
      new CustomEvent(ACCOUNT_DRAWINGS_EVENT, {
        detail: { owner: entry.owner, symbol: entry.symbol },
      }),
    );
  }
}

export function setDrawingView(entry: DrawingEntry, drawings: DrawingLine[]) {
  if (canonical(entry.view) === canonical(drawings)) {
    return;
  }
  entry.previous = entry.view;
  entry.view = structuredClone(drawings);
  notifyDrawingEntry(entry, true);
}

export function projectDrawingView(entry: DrawingEntry, publish = true) {
  const result = rebaseDrawings(
    entry.base?.document.drawings ?? entry.view,
    entry.pending,
  );
  // Keep a conflicting local edit visible until its owner chooses a resolution.
  const view = new Map(result.drawings.map((drawing) => [drawing.id, drawing]));
  for (const pending of entry.pending) {
    if (result.conflicts.includes(pending.id)) {
      if (pending.after) {
        view.set(pending.id, pending.after);
      } else {
        view.delete(pending.id);
      }
    }
  }
  if (publish) {
    setDrawingView(entry, [...view.values()]);
  } else {
    entry.view = structuredClone([...view.values()]);
    entry.previous = entry.view;
  }

  return result;
}

export function queueDrawing(entry: DrawingEntry, id: string, after: DrawingLine | null) {
  const previous = entry.pending.find((item) => item.id === id);
  const sent = entry.inflight.find((item) => item.id === id);
  const before = previous
    ? previous.before
    : entry.base
      ? (entry.base.document.drawings.find((item) => item.id === id) ?? null)
      : (entry.previous.find((item) => item.id === id) ?? null);
  const mutation = { id, before: structuredClone(before), after: structuredClone(after) };
  entry.pending = entry.pending.filter((item) => item.id !== id);
  if (canonical(before) !== canonical(after) || sent) {
    entry.pending.push(mutation);
  }
  entry.state = entry.state === 'offline' ? 'offline' : 'saving';
  entry.error = '';
  persistDrawingEntry(entry);
  notifyDrawingEntry(entry);
}

export const drawingChanges = {
  subscribe(listener: () => void) {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  },
  snapshot: () => revision,
};

export function signalDrawingUpdate(entry: DrawingEntry) {
  try {
    localStorage.setItem(
      DRAWING_INVALIDATION_KEY,
      JSON.stringify({
        owner: entry.owner,
        symbol: entry.symbol,
        nonce: crypto.randomUUID(),
      }),
    );
  } catch {
    /* Polling also refreshes other sessions. */
  }
}

export function clearAccountDrawingMemory() {
  entries.clear();
  revision++;
}
