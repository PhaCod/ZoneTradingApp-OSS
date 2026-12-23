import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../src/shared/api/http.ts';
import { sessionStore } from '../../../src/features/auth/session.ts';
import {
  clearAccountDrawingMemory,
  drawingEntry,
} from '../../../src/features/account-drawings/store.ts';
import {
  flushAccountDrawings,
  listAccountDrawings,
  refreshAccountDrawings,
  removeAccountDrawings,
  resolveDrawingConflict,
  saveAccountDrawing,
  watchAccountDrawings,
} from '../../../src/features/account-drawings/sync.ts';
import type {
  DrawingLine,
  DrawingRecord,
} from '../../../src/features/account-drawings/model.ts';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../../../src/features/auth/api.ts', () => ({ accountRequest: request }));

const owner = 'drawing-account';
const line = (id: string, price = 1): DrawingLine => ({
  id,
  type: 'horizontal',
  price,
  color: '#123456',
});
let server: DrawingRecord;

beforeEach(() => {
  localStorage.clear();
  clearAccountDrawingMemory();
  sessionStore.set({
    user: { id: owner, email: 'test@example.test' },
    accessToken: 'access',
    refreshToken: 'refresh',
  });
  server = { revision: 1, document: { version: 1, drawings: [] } };
  request.mockReset().mockImplementation(async (_path: string, options?: RequestInit) => {
    if (options?.method === 'PUT') {
      const body = JSON.parse(String(options.body)) as DrawingRecord;
      if (body.revision !== server.revision) {
        throw new ApiError(409, 'Stale');
      }
      server = {
        revision: server.revision + 1,
        document: structuredClone(body.document),
      };
    }

    return structuredClone(server);
  });
});

afterEach(() => {
  sessionStore.set(null);
  clearAccountDrawingMemory();
});

describe('account drawing synchronization', () => {
  it('saves account drawings outside any workspace and reloads the authoritative set', async () => {
    await saveAccountDrawing(owner, 'XAUUSD', line('one'));
    expect(server.document.drawings).toEqual([line('one')]);
    clearAccountDrawingMemory();
    expect(await listAccountDrawings(owner, 'XAUUSD')).toEqual([line('one')]);
    expect(drawingEntry(owner, 'XAUUSD').state).toBe('saved');
  });

  it('retains an offline mutation across reload and retries it later', async () => {
    const normal = request.getMockImplementation()!;
    request.mockImplementation((path: string, options?: RequestInit) =>
      options?.method === 'PUT'
        ? Promise.reject(new Error('Offline'))
        : normal(path, options),
    );
    await expect(saveAccountDrawing(owner, 'XAUUSD', line('offline'))).rejects.toThrow(
      'Offline',
    );
    expect(drawingEntry(owner, 'XAUUSD').state).toBe('offline');
    clearAccountDrawingMemory();
    expect(drawingEntry(owner, 'XAUUSD').view).toEqual([line('offline')]);
    request.mockImplementation(normal);
    await flushAccountDrawings(drawingEntry(owner, 'XAUUSD'));
    expect(server.document.drawings).toEqual([line('offline')]);
    expect(drawingEntry(owner, 'XAUUSD').pending).toEqual([]);
  });

  it('merges a concurrent addition after a revision conflict', async () => {
    await listAccountDrawings(owner, 'XAUUSD');
    server = { revision: 2, document: { version: 1, drawings: [line('other-device')] } };
    await saveAccountDrawing(owner, 'XAUUSD', line('local'));
    expect(server.document.drawings.map((item) => item.id)).toEqual([
      'other-device',
      'local',
    ]);
  });

  it('queues an edit made while its previous write is in flight', async () => {
    await listAccountDrawings(owner, 'XAUUSD');
    const normal = request.getMockImplementation()!;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    request.mockImplementation(async (path: string, options?: RequestInit) => {
      if (options?.method === 'PUT' && first) {
        first = false;
        await gate;
      }

      return normal(path, options);
    });
    const saving = saveAccountDrawing(owner, 'XAUUSD', line('moving', 1));
    await vi.waitFor(() =>
      expect(drawingEntry(owner, 'XAUUSD').inflight).toHaveLength(1),
    );
    const updating = saveAccountDrawing(owner, 'XAUUSD', line('moving', 2));
    release();
    await Promise.all([saving, updating]);
    expect(server.document.drawings).toEqual([line('moving', 2)]);
    expect(drawingEntry(owner, 'XAUUSD').pending).toEqual([]);
  });

  it('does not silently overwrite competing changes to the same drawing field', async () => {
    server.document.drawings = [line('same')];
    await listAccountDrawings(owner, 'XAUUSD');
    server = { revision: 2, document: { version: 1, drawings: [line('same', 3)] } };
    await saveAccountDrawing(owner, 'XAUUSD', line('same', 2));
    expect(drawingEntry(owner, 'XAUUSD').state).toBe('conflict');
    expect(server.document.drawings).toEqual([line('same', 3)]);
    await resolveDrawingConflict(owner, 'copies');
    expect(server.document.drawings).toHaveLength(2);
    expect(server.document.drawings.find((item) => item.id !== 'same')?.price).toBe(2);
    expect(new Set(server.document.drawings.map((item) => item.id)).size).toBe(2);
  });

  it('applies remote edits and deletions while a symbol is being viewed', async () => {
    server.document.drawings = [line('same')];
    await listAccountDrawings(owner, 'XAUUSD');
    const stop = watchAccountDrawings(owner, 'XAUUSD');
    server = { revision: 2, document: { version: 1, drawings: [] } };
    await refreshAccountDrawings(owner);
    expect(drawingEntry(owner, 'XAUUSD').view).toEqual([]);
    stop();
  });

  it('keeps local deletions queued and does not resurrect them after retry', async () => {
    server.document.drawings = [line('one'), line('two')];
    await listAccountDrawings(owner, 'XAUUSD');
    await removeAccountDrawings(owner, 'XAUUSD', ['one']);
    expect(server.document.drawings).toEqual([line('two')]);
    clearAccountDrawingMemory();
    expect(await listAccountDrawings(owner, 'XAUUSD')).toEqual([line('two')]);
  });

  it('can explicitly restore a deleted drawing with the same identity', async () => {
    await saveAccountDrawing(owner, 'XAUUSD', line('undo'));
    await removeAccountDrawings(owner, 'XAUUSD', ['undo']);
    expect(server.document.drawings).toEqual([]);
    await saveAccountDrawing(owner, 'XAUUSD', line('undo'));
    expect(server.document.drawings).toEqual([line('undo')]);
    expect(drawingEntry(owner, 'XAUUSD').state).toBe('saved');
  });

  it('never applies a response to a different signed-in account', async () => {
    let release = (_record: DrawingRecord) => {};
    request.mockImplementationOnce(
      () =>
        new Promise<DrawingRecord>((resolve) => {
          release = resolve;
        }),
    );
    const pending = listAccountDrawings(owner, 'XAUUSD');
    sessionStore.set({
      user: { id: 'other', email: 'other@example.test' },
      accessToken: 'other',
      refreshToken: 'other',
    });
    release({ revision: 2, document: { version: 1, drawings: [line('private')] } });
    await pending;
    expect(drawingEntry('other', 'XAUUSD').view).toEqual([]);
    expect(drawingEntry(owner, 'XAUUSD').base).toBeNull();
  });
});
