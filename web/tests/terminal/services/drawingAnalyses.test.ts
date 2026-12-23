import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { storage } from '../../terminal-storage.ts';
import {
  initializeTerminalStorage,
  terminalSnapshot,
} from '../../../src/features/terminal/integration/storage.ts';
import {
  saveDrawingAnalysis,
  updateDrawingAnalysis,
  getDrawingAnalysis,
  listDrawingAnalyses,
  deleteDrawingAnalysis,
  disposeDrawingAnalyses,
} from '../../../src/features/terminal/services/drawingAnalyses.ts';

const drawing = {
  id: 'line',
  type: 'trendline' as const,
  color: '#123456',
  price: 100,
  time: 100,
  price2: 120,
  time2: 200,
};
beforeEach(() => {
  storage.clear();
  disposeDrawingAnalyses();
  storage.setItem('user', JSON.stringify({ id: 'owner' }));
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
  disposeDrawingAnalyses();
});

it('saves an immutable named analysis inside the workspace without changing legacy documents', async () => {
  const input = {
    symbol: 'XAUUSD',
    name: 'London',
    timeframe: '5m' as const,
    drawings: [{ ...drawing }],
    viewport: { start: 100, end: 200 },
  };
  const result = await saveDrawingAnalysis(input);
  input.drawings[0]!.price = 333;
  expect(result.status).toBe('workspace');
  expect((await getDrawingAnalysis('XAUUSD', result.id)).drawings[0]?.price).toBe(100);
  expect(fetch).not.toHaveBeenCalled();
});
it('updates the same identity and preserves creation time, including an empty analysis', async () => {
  const original = await saveDrawingAnalysis({
    symbol: 'XAUUSD',
    name: 'Original',
    timeframe: '5m',
    drawings: [drawing],
  });
  const next = await updateDrawingAnalysis(original.id, {
    symbol: 'XAUUSD',
    name: 'Reviewed',
    timeframe: '1h',
    drawings: [],
  });
  expect(next).toMatchObject({
    id: original.id,
    createdAt: original.createdAt,
    name: 'Reviewed',
    timeframe: '1h',
    drawingCount: 0,
  });
  expect((await getDrawingAnalysis('XAUUSD', original.id)).drawings).toEqual([]);
  await expect(
    updateDrawingAnalysis(original.id, {
      symbol: 'EURUSD',
      name: 'Invalid',
      timeframe: '5m',
      drawings: [],
    }),
  ).rejects.toThrow('no longer exists');
});
it('roundtrips analyses with the workspace snapshot and retains deletions', async () => {
  const saved = await saveDrawingAnalysis({
    symbol: 'XAUUSD',
    name: 'Session',
    timeframe: '5m',
    drawings: [drawing],
  });
  const snapshot = structuredClone(terminalSnapshot());
  initializeTerminalStorage('empty', { version: 1, values: {} });
  expect(await listDrawingAnalyses('XAUUSD')).toEqual([]);
  initializeTerminalStorage('restored', snapshot);
  expect((await listDrawingAnalyses('XAUUSD'))[0]?.id).toBe(saved.id);
  await deleteDrawingAnalysis('XAUUSD', saved.id);
  await expect(getDrawingAnalysis('XAUUSD', saved.id)).rejects.toThrow(
    'no longer exists',
  );
});
it('isolates analyses by account and symbol', async () => {
  const saved = await saveDrawingAnalysis({
    symbol: 'XAUUSD',
    name: 'Private',
    timeframe: '5m',
    drawings: [drawing],
  });
  storage.setItem('user', JSON.stringify({ id: 'other' }));
  expect(await listDrawingAnalyses('XAUUSD')).toEqual([]);
  await expect(getDrawingAnalysis('XAUUSD', saved.id)).rejects.toThrow();
  storage.setItem('user', JSON.stringify({ id: 'owner' }));
  expect(await listDrawingAnalyses('EURUSD')).toEqual([]);
});
