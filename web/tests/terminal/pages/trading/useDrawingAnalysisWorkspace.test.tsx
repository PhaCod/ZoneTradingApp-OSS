import { storage as localStorage } from '../../../terminal-storage.ts';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useDrawingAnalysisWorkspace } from '../../../../src/features/terminal/pages/trading/useDrawingAnalysisWorkspace.ts';
import {
  saveDrawingAnalysis,
  updateDrawingAnalysis,
  type DrawingAnalysis,
  type SavedAnalysisMeta,
} from '../../../../src/features/terminal/services/drawingAnalyses.ts';
import type { DrawingLine } from '../../../../src/features/terminal/pages/trading/constants.ts';
vi.mock('../../../../src/features/terminal/services/drawingAnalyses.ts', () => ({
  saveDrawingAnalysis: vi.fn(),
  updateDrawingAnalysis: vi.fn(),
}));
const line = {
  id: 'saved-line',
  type: 'trendline',
  price: 100,
  price2: 110,
  time: 100,
  time2: 200,
  color: '#123456',
} as DrawingLine;
const analysis: DrawingAnalysis = {
  id: 'plan-a',
  name: 'Plan A',
  symbol: 'XAUUSD',
  timeframe: '5m',
  createdAt: '2026-11-01T00:00:00Z',
  drawingCount: 1,
  drawings: [line],
  viewport: { start: 100, end: 200 },
};
const meta: SavedAnalysisMeta = { ...analysis, status: 'synced', revision: 'server' };
const options = () => ({
  owner: 'user',
  symbol: 'XAUUSD',
  timeframe: '1h' as const,
  panelId: 'single',
  drawings: [{ ...line, id: 'working-b' }],
  onAdd: vi.fn(),
  onUpdate: vi.fn(),
  onRemove: vi.fn(),
  onClear: vi.fn(),
  onUndo: vi.fn(),
  onRedo: vi.fn(),
  getViewport: () => ({ start: 300, end: 400 }),
  navigate: vi.fn(),
});
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.mocked(updateDrawingAnalysis).mockResolvedValue(meta);
  vi.mocked(saveDrawingAnalysis).mockResolvedValue({ ...meta, id: 'copy' });
});
it('edits saved drawings independently and restores the working chart and timeframe', () => {
  const p = options();
  const { result } = renderHook(() => useDrawingAnalysisWorkspace(p));
  act(() => result.current.host.open(analysis));
  expect(p.navigate).toHaveBeenLastCalledWith('5m', analysis.viewport);
  act(() => result.current.update({ ...line, price: 123 }));
  expect(result.current.host.drawings[0]?.price).toBe(123);
  expect(result.current.host.current?.dirty).toBe(true);
  expect(p.onUpdate).not.toHaveBeenCalled();
  expect(p.drawings[0]?.id).toBe('working-b');
  act(() => result.current.undo());
  expect(result.current.host.drawings[0]?.price).toBe(100);
  expect(result.current.host.current?.dirty).toBe(false);
  act(() => result.current.redo());
  expect(result.current.host.drawings[0]?.price).toBe(123);
  act(() => result.current.host.close());
  expect(result.current.host.drawings).toEqual(p.drawings);
  expect(p.navigate).toHaveBeenLastCalledWith('1h', { start: 300, end: 400 });
  act(() => result.current.host.open(analysis));
  expect(result.current.host.drawings[0]?.price).toBe(123);
});
it('overwrites the opened id and saves an empty edited analysis', async () => {
  const { result } = renderHook(() => useDrawingAnalysisWorkspace(options()));
  act(() => result.current.host.open(analysis));
  act(() => result.current.clear());
  await act(async () => {
    await result.current.host.save({ name: 'Updated' });
  });
  expect(updateDrawingAnalysis).toHaveBeenCalledWith(
    'plan-a',
    expect.objectContaining({ name: 'Updated', drawings: [] }),
  );
  expect(saveDrawingAnalysis).not.toHaveBeenCalled();
  expect(result.current.host.current?.dirty).toBe(false);
});
it('saves a separate copy without overwriting the original', async () => {
  const { result } = renderHook(() => useDrawingAnalysisWorkspace(options()));
  act(() => result.current.host.open(analysis));
  act(() => result.current.add({ ...line, id: 'extra' }));
  await act(async () => {
    await result.current.host.save({ name: 'Plan C', asNew: true });
  });
  expect(saveDrawingAnalysis).toHaveBeenCalledWith(
    expect.objectContaining({
      name: 'Plan C',
      drawings: [line, { ...line, id: 'extra' }],
    }),
  );
  expect(updateDrawingAnalysis).not.toHaveBeenCalled();
  expect(result.current.host.current).toMatchObject({ id: 'copy', dirty: false });
});
it('retains edits made during an overwrite as unsaved changes', async () => {
  let complete!: (value: SavedAnalysisMeta) => void;
  vi.mocked(updateDrawingAnalysis).mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const { result } = renderHook(() => useDrawingAnalysisWorkspace(options()));
  act(() => result.current.host.open(analysis));
  act(() => result.current.update({ ...line, price: 120 }));
  let pending!: ReturnType<typeof result.current.host.save>;
  act(() => {
    pending = result.current.host.save({ name: 'Updated' });
  });
  act(() => result.current.update({ ...line, price: 130 }));
  await act(async () => {
    complete(meta);
    expect((await pending).changedDuringSave).toBe(true);
  });
  expect(result.current.host.drawings[0]?.price).toBe(130);
  expect(result.current.host.current?.dirty).toBe(true);
});
it('restores an edited draft after remount and isolates symbols and accounts', () => {
  const p = options();
  const view = renderHook((value) => useDrawingAnalysisWorkspace(value), {
    initialProps: p,
  });
  act(() => view.result.current.host.open(analysis));
  act(() => view.result.current.update({ ...line, price: 321 }));
  view.unmount();
  const next = renderHook((value) => useDrawingAnalysisWorkspace(value), {
    initialProps: p,
  });
  expect(next.result.current.host.drawings[0]?.price).toBe(321);
  expect(next.result.current.host.current?.dirty).toBe(true);
  next.rerender({ ...p, symbol: 'EURUSD' });
  expect(next.result.current.host.current).toBeUndefined();
  next.rerender({ ...p, owner: 'another' });
  expect(next.result.current.host.current).toBeUndefined();
  next.rerender(p);
  expect(next.result.current.host.drawings[0]?.price).toBe(321);
});
it('clears the working chart only after a confirmed save', async () => {
  let complete!: (value: SavedAnalysisMeta) => void;
  vi.mocked(saveDrawingAnalysis).mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const p = options();
  const { result } = renderHook(() => useDrawingAnalysisWorkspace(p));
  let pending!: ReturnType<typeof result.current.host.save>;
  act(() => {
    pending = result.current.host.save({ name: 'A', startNew: true });
  });
  expect(p.onClear).not.toHaveBeenCalled();
  await act(async () => {
    complete(meta);
    expect((await pending).startedNew).toBe(true);
  });
  expect(p.onClear).toHaveBeenCalledOnce();
});
it('keeps concurrent working edits and pending cloud saves when starting a new analysis', async () => {
  let complete!: (value: SavedAnalysisMeta) => void;
  vi.mocked(saveDrawingAnalysis).mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const p = options();
  const { result, rerender } = renderHook((value) => useDrawingAnalysisWorkspace(value), {
    initialProps: p,
  });
  let pending!: ReturnType<typeof result.current.host.save>;
  act(() => {
    pending = result.current.host.save({ name: 'A', startNew: true });
  });
  rerender({ ...p, drawings: [...p.drawings, { ...line, id: 'new' }] });
  await act(async () => {
    complete(meta);
    expect((await pending).startedNew).toBe(false);
  });
  vi.mocked(saveDrawingAnalysis).mockResolvedValue({ ...meta, status: 'pending' });
  await act(async () => {
    expect(
      (await result.current.host.save({ name: 'B', startNew: true })).startedNew,
    ).toBe(false);
  });
  expect(p.onClear).not.toHaveBeenCalled();
});
it('ignores a save acknowledgement after switching accounts', async () => {
  let complete!: (value: SavedAnalysisMeta) => void;
  vi.mocked(updateDrawingAnalysis).mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const p = options();
  const { result, rerender } = renderHook((value) => useDrawingAnalysisWorkspace(value), {
    initialProps: p,
  });
  act(() => result.current.host.open(analysis));
  let pending!: ReturnType<typeof result.current.host.save>;
  act(() => {
    pending = result.current.host.save({ name: 'A' });
  });
  rerender({ ...p, owner: 'another' });
  await act(async () => {
    complete(meta);
    await pending;
  });
  expect(result.current.host.current).toBeUndefined();
  expect(result.current.host.drawings).toEqual(p.drawings);
});
