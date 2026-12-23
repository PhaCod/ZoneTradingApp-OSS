import { terminalStorage } from '../integration/storage.ts';
import type { DrawingLine } from '../pages/trading/constants.ts';
import { getDrawingAccountId } from './drawingSession.ts';
import { canonical } from '../../account-drawings/model.ts';
import {
  drawingEntry,
  setDrawingView,
  type ServerSymbolDrawingIdentity,
} from '../../account-drawings/store.ts';
import {
  listAccountDrawings,
  removeAccountDrawings,
  saveAccountDrawing,
} from '../../account-drawings/sync.ts';

// Guests keep workspace-scoped drawings; authenticated MT5 aliases share by server/symbol.
export const DRAWINGS_CHANGED_EVENT = 'opencharts:drawings-changed';

type Scope = { owner: string | null; symbol: string };
export interface CanonicalDrawingIdentity extends ServerSymbolDrawingIdentity {
  key: string;
}

const documents = new Map<string, { raw: string; drawings: DrawingLine[] }>();

const revisions = new Map<string, number>();

const scopeId = (scope: Scope) => JSON.stringify([scope.owner, scope.symbol]);

export const drawingCacheKey = (symbol: string, owner: string | null) =>
  owner ? `oc_drawings:${owner}:${symbol}` : `oc_drawings_${symbol}`;

export function drawingRevision(symbol: string, owner: string | null): number {
  return revisions.get(scopeId({ symbol, owner })) ?? 0;
}

function invalidate(scope: Scope): void {
  const id = scopeId(scope);
  revisions.set(id, (revisions.get(id) ?? 0) + 1);
}

export function readDrawingCache(
  symbol: string,
  owner: string | null,
  identity?: ServerSymbolDrawingIdentity,
): DrawingLine[] {
  const key = drawingCacheKey(symbol, owner);
  const raw = terminalStorage.getItem(key) ?? '[]';
  let cached = documents.get(key);
  if (!cached || cached.raw !== raw) {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new Error('Saved drawings could not be read.');
    }
    const drawings = parsed.filter(
      (d): d is DrawingLine => !!d && typeof d === 'object' && typeof d.id === 'string',
    );
    cached = { raw, drawings };
    documents.set(key, cached);
  }

  if (owner) {
    return drawingEntry(owner, symbol, cached.drawings, identity).view;
  }

  return cached.drawings;
}

function migratedDrawingId(id: string, source: string, drawing: DrawingLine): string {
  const value = `${source}\0${canonical(drawing)}`;
  let first = 2166136261;
  let second = 5381;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 16777619);
    second = Math.imul(second, 33) ^ code;
  }
  const suffix = `${(first >>> 0).toString(36)}${(second >>> 0).toString(36)}`;

  return `${id.slice(0, 150 - suffix.length - 1)}~${suffix}`;
}

export function migrateGuestDrawingAliases(identity: CanonicalDrawingIdentity): void {
  const marker = `zonetrading.drawing-alias-migration:${identity.key}`;
  if (terminalStorage.getItem(marker) === '1') {
    return;
  }
  const drawings = new Map(
    readDrawingCache(identity.key, null).map((drawing) => [drawing.id, drawing]),
  );
  for (const alias of identity.legacySymbols) {
    for (const drawing of readDrawingCache(alias, null)) {
      const current = drawings.get(drawing.id);
      if (!current) {
        drawings.set(drawing.id, drawing);
      } else if (canonical(current) !== canonical(drawing)) {
        let id = migratedDrawingId(drawing.id, alias, drawing);
        while (drawings.has(id) && canonical(drawings.get(id)) !== canonical(drawing)) {
          id = migratedDrawingId(id, alias, drawing);
        }
        if (!drawings.has(id)) {
          drawings.set(id, { ...drawing, id });
        }
      }
    }
  }
  writeDrawingCache(identity.key, null, [...drawings.values()]);
  terminalStorage.setItem(marker, '1');
}

export function writeDrawingCache(
  symbol: string,
  owner: string | null,
  drawings: DrawingLine[],
  identity?: ServerSymbolDrawingIdentity,
): void {
  if (owner) {
    const entry = drawingEntry(owner, symbol, [], identity);
    if (JSON.stringify(entry.view) !== JSON.stringify(drawings)) {
      setDrawingView(entry, drawings);
      invalidate({ symbol, owner });
    }

    return;
  }
  const key = drawingCacheKey(symbol, owner);
  const raw = JSON.stringify(drawings);
  if (terminalStorage.getItem(key) === raw) {
    return;
  }
  terminalStorage.setItem(key, raw);
  documents.set(key, { raw, drawings });
  invalidate({ symbol, owner });
  window.dispatchEvent(
    new CustomEvent(DRAWINGS_CHANGED_EVENT, { detail: { symbol, owner } }),
  );
}

export const persistentDrawings = {
  async list(
    symbol: string,
    identity?: CanonicalDrawingIdentity,
  ): Promise<DrawingLine[]> {
    const owner = getDrawingAccountId();
    if (owner) {
      return listAccountDrawings(owner, symbol, identity).catch(() =>
        structuredClone(readDrawingCache(symbol, owner, identity)),
      );
    }

    return structuredClone(readDrawingCache(symbol, null));
  },
  async save(
    symbol: string,
    _timeframe: string,
    drawing: DrawingLine,
    identity?: CanonicalDrawingIdentity,
  ) {
    const owner = getDrawingAccountId();
    if (owner) {
      await saveAccountDrawing(owner, symbol, drawing, identity).catch(() => {});

      return { saved: drawingEntry(owner, symbol).state === 'saved' };
    }
    const saved = readDrawingCache(symbol, owner);
    const exists = saved.some((item) => item.id === drawing.id);
    const next = exists
      ? saved.map((item) => (item.id === drawing.id ? drawing : item))
      : [...saved, drawing];
    writeDrawingCache(symbol, owner, structuredClone(next));

    return { saved: true };
  },
  async remove(symbol: string, id: string, identity?: CanonicalDrawingIdentity) {
    const owner = getDrawingAccountId();
    if (owner) {
      await removeAccountDrawings(owner, symbol, [id], identity).catch(() => {});

      return { deleted: true };
    }
    writeDrawingCache(
      symbol,
      owner,
      readDrawingCache(symbol, owner).filter((item) => item.id !== id),
    );

    return { deleted: true };
  },
  async clear(symbol: string, ids?: string[], identity?: CanonicalDrawingIdentity) {
    const owner = getDrawingAccountId();
    if (owner) {
      const entry = drawingEntry(owner, symbol, [], identity);
      await removeAccountDrawings(
        owner,
        symbol,
        ids ?? entry.view.map((drawing) => drawing.id),
        identity,
      ).catch(() => {});

      return { cleared: true };
    }
    writeDrawingCache(symbol, null, []);

    return { cleared: true };
  },
};

export async function flushPendingDrawings(_owner = getDrawingAccountId()) {
  window.dispatchEvent(new Event('zonetrading:flush-terminal'));
}

export function disposeDrawingPersistence() {
  documents.clear();
  revisions.clear();
}
