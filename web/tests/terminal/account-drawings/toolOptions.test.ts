import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../src/shared/api/http.ts';
import { sessionStore } from '../../../src/features/auth/session.ts';
import {
  clearAccountDrawingMemory,
  drawingEntry,
} from '../../../src/features/account-drawings/store.ts';
import {
  listAccountDrawings,
  saveAccountDrawing,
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

const options = (id: string, rowSize: number): DrawingLine => ({
  id,
  type: 'fixed-range-volume-profile',
  price: 1,
  price2: 2,
  time: 10,
  time2: 20,
  color: '#2962ff',
  toolOptions: { rowsLayout: 'ticks-per-row', rowSize, future: { kept: true } },
});

describe('account drawing tool options', () => {
  it('saves and reloads tool options unchanged', async () => {
    await saveAccountDrawing(owner, 'XAUUSD', options('vp', 6));
    expect(server.document.drawings).toEqual([options('vp', 6)]);
    clearAccountDrawingMemory();
    expect(await listAccountDrawings(owner, 'XAUUSD')).toEqual([options('vp', 6)]);
  });

  it('merges an option edit with a concurrent edit of another field', async () => {
    server.document.drawings = [options('vp', 6), line('other')];
    await listAccountDrawings(owner, 'XAUUSD');
    server = {
      revision: 2,
      document: { version: 1, drawings: [{ ...options('vp', 6), color: '#ff0000' }] },
    };
    await saveAccountDrawing(owner, 'XAUUSD', options('vp', 9));
    expect(drawingEntry(owner, 'XAUUSD').state).toBe('saved');
    expect(server.document.drawings).toEqual([{ ...options('vp', 9), color: '#ff0000' }]);
  });
});
