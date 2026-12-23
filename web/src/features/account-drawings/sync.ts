import { ApiError } from '../../shared/api/http.ts';
import { accountRequest } from '../auth/api.ts';
import { sessionStore } from '../auth/session.ts';
import {
  applyDelta,
  canonical,
  rebaseDrawings,
  type DrawingLine,
  type DrawingRecord,
} from './model.ts';
import {
  accountDrawingEntries,
  drawingEntry,
  notifyDrawingEntry,
  persistDrawingEntry,
  projectDrawingView,
  queueDrawing,
  signalDrawingUpdate,
  validRecord,
  type DrawingEntry,
} from './store.ts';

const belongsToSession = (entry: DrawingEntry) =>
  sessionStore.getSnapshot()?.user.id === entry.owner;
const endpoint = (entry: DrawingEntry) =>
  entry.identity
    ? '/profile/drawings/server-symbol'
    : `/profile/drawings/${encodeURIComponent(entry.symbol)}`;
const endpointUrl = (entry: DrawingEntry) => {
  if (!entry.identity) {
    return endpoint(entry);
  }
  const query = new URLSearchParams({
    server: entry.identity.server,
    symbol: entry.identity.symbol,
  });
  for (const legacySymbol of entry.identity.legacySymbols) {
    query.append('legacySymbols', legacySymbol);
  }

  return `${endpoint(entry)}?${query}`;
};
const writeBody = (
  entry: DrawingEntry,
  revision: number,
  document: DrawingRecord['document'],
) => ({
  ...(entry.identity
    ? {
        server: entry.identity.server,
        symbol: entry.identity.symbol,
        legacySymbols: entry.identity.legacySymbols,
      }
    : {}),
  revision,
  document,
});

function failed(entry: DrawingEntry, error: unknown) {
  if (!belongsToSession(entry)) {
    return;
  }
  entry.state = 'offline';
  entry.error = error instanceof Error ? error.message : String(error);
  persistDrawingEntry(entry);
  notifyDrawingEntry(entry);
}

export function loadAccountDrawings(entry: DrawingEntry, refresh = false): Promise<void> {
  if (entry.loading) {
    return entry.loading;
  }
  if (entry.loaded && !refresh) {
    return Promise.resolve();
  }
  if (!belongsToSession(entry)) {
    return Promise.reject(new DOMException('Drawing account changed', 'AbortError'));
  }
  entry.loading = accountRequest<DrawingRecord>(endpointUrl(entry))
    .then((record) => {
      if (!belongsToSession(entry)) {
        return;
      }
      if (!validRecord(record)) {
        throw new Error('Invalid account drawing response');
      }
      if (!entry.base || record.revision >= entry.base.revision) {
        entry.base = record;
      }
      entry.loaded = true;
      const rebased = projectDrawingView(entry);
      entry.state = rebased.conflicts.length
        ? 'conflict'
        : entry.pending.length
          ? entry.state === 'offline'
            ? 'offline'
            : 'saving'
          : 'saved';
      entry.error = '';
      persistDrawingEntry(entry);
      notifyDrawingEntry(entry);
    })
    .catch((error: unknown) => {
      failed(entry, error);
      throw error;
    })
    .finally(() => {
      entry.loading = undefined;
    });

  return entry.loading;
}

async function save(entry: DrawingEntry) {
  await loadAccountDrawings(entry);
  let attempts = 0;
  while (entry.pending.length && belongsToSession(entry) && attempts++ < 5) {
    const base = entry.base!;
    const rebased = rebaseDrawings(base.document.drawings, entry.pending);
    if (rebased.conflicts.length) {
      entry.state = 'conflict';
      notifyDrawingEntry(entry);

      return;
    }
    const sent = [...entry.pending];
    if (canonical(rebased.drawings) === canonical(base.document.drawings)) {
      entry.pending = [];
      break;
    }
    entry.inflight = sent;
    if (entry.state !== 'offline') {
      entry.state = 'saving';
    }
    notifyDrawingEntry(entry);
    try {
      const body = JSON.stringify(
        writeBody(entry, base.revision, { version: 1, drawings: rebased.drawings }),
      );
      const record = await accountRequest<DrawingRecord>(endpoint(entry), {
        method: 'PUT',
        body,
        keepalive: new Blob([body]).size < 60000,
      });
      if (!belongsToSession(entry)) {
        return;
      }
      if (!validRecord(record)) {
        throw new Error('Invalid saved drawing response');
      }
      entry.base = record;
      entry.pending = entry.pending
        .filter((item) => !sent.includes(item))
        .map((mutation) => {
          const previous = sent.find((item) => item.id === mutation.id);
          if (!previous) {
            return mutation;
          }
          const acknowledged =
            record.document.drawings.find((item) => item.id === mutation.id) ?? null;

          return {
            ...mutation,
            before: acknowledged,
            after:
              mutation.after && previous.after && acknowledged
                ? applyDelta(acknowledged, previous.after, mutation.after)
                : mutation.after,
          };
        });
      persistDrawingEntry(entry);
      projectDrawingView(entry);
      signalDrawingUpdate(entry);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        await loadAccountDrawings(entry, true);
        continue;
      }
      throw error;
    } finally {
      entry.inflight = [];
    }
  }
  if (!belongsToSession(entry)) {
    return;
  }
  entry.state = entry.pending.length ? 'saving' : 'saved';
  persistDrawingEntry(entry);
  notifyDrawingEntry(entry);
}

export function flushAccountDrawings(entry: DrawingEntry): Promise<void> {
  if (entry.saving) {
    return entry.saving;
  }
  if (!entry.pending.length) {
    if (entry.loaded) {
      entry.state = 'saved';
      persistDrawingEntry(entry);
      notifyDrawingEntry(entry);
    }

    return Promise.resolve();
  }
  if (!belongsToSession(entry)) {
    return Promise.resolve();
  }
  entry.saving = save(entry)
    .catch((error: unknown) => {
      failed(entry, error);
      throw error;
    })
    .finally(() => {
      entry.saving = undefined;
    });

  return entry.saving;
}

export async function listAccountDrawings(
  owner: string,
  symbol: string,
  identity?: DrawingEntry['identity'],
) {
  const entry = drawingEntry(owner, symbol, [], identity);
  await loadAccountDrawings(entry, true);
  if (entry.pending.length) {
    void flushAccountDrawings(entry).catch(() => {});
  }

  return structuredClone(entry.view);
}

export function saveAccountDrawing(
  owner: string,
  symbol: string,
  drawing: DrawingLine,
  identity?: DrawingEntry['identity'],
) {
  const entry = drawingEntry(owner, symbol, [], identity);
  queueDrawing(entry, drawing.id, drawing);
  projectDrawingView(entry);

  return flushAccountDrawings(entry);
}

export function removeAccountDrawings(
  owner: string,
  symbol: string,
  ids: string[],
  identity?: DrawingEntry['identity'],
) {
  const entry = drawingEntry(owner, symbol, [], identity);
  for (const id of ids) {
    queueDrawing(entry, id, null);
  }
  projectDrawingView(entry);

  return flushAccountDrawings(entry);
}

export function watchAccountDrawings(
  owner: string,
  symbol: string,
  identity?: DrawingEntry['identity'],
) {
  const entry = drawingEntry(owner, symbol, [], identity);
  entry.watchers++;

  return () => {
    entry.watchers = Math.max(0, entry.watchers - 1);
  };
}

export async function refreshAccountDrawings(owner: string) {
  await Promise.allSettled(
    accountDrawingEntries(owner)
      .filter((entry) => entry.watchers || entry.pending.length)
      .map(async (entry) => {
        if (entry.saving) {
          return;
        }
        await loadAccountDrawings(entry, true);
        if (entry.state !== 'conflict') {
          await flushAccountDrawings(entry);
        }
      }),
  );
}

export async function resolveDrawingConflict(
  owner: string,
  resolution: 'remote' | 'copies',
) {
  for (const entry of accountDrawingEntries(owner).filter(
    (item) => item.state === 'conflict',
  )) {
    await loadAccountDrawings(entry, true);
    if (!belongsToSession(entry)) {
      return;
    }
    const pending = [...entry.pending];
    const conflicting = new Set(
      rebaseDrawings(entry.base!.document.drawings, pending).conflicts,
    );
    entry.pending = pending.filter((mutation) => !conflicting.has(mutation.id));
    if (resolution === 'copies') {
      for (const mutation of pending) {
        if (conflicting.has(mutation.id) && mutation.after) {
          const copy = { ...mutation.after, id: crypto.randomUUID() };
          queueDrawing(entry, copy.id, copy);
        }
      }
    }
    projectDrawingView(entry);
    entry.state = entry.pending.length ? 'saving' : 'saved';
    persistDrawingEntry(entry);
    notifyDrawingEntry(entry);
    await flushAccountDrawings(entry);
  }
}

export async function importAccountDrawings(
  owner: string,
  symbol: string,
  drawings: DrawingLine[],
) {
  const entry = drawingEntry(owner, symbol);
  await loadAccountDrawings(entry);
  if (!belongsToSession(entry)) {
    return;
  }
  for (const drawing of drawings) {
    const previous = entry.view.find((item) => item.id === drawing.id);
    if (canonical(previous) === canonical(drawing)) {
      continue;
    }
    const copy = previous ? { ...drawing, id: crypto.randomUUID() } : drawing;
    queueDrawing(entry, copy.id, copy);
  }
  projectDrawingView(entry);
  await flushAccountDrawings(entry);
}
