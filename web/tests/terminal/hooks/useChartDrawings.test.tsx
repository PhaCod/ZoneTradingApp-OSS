import { storage as localStorage } from '../../terminal-storage.ts';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useChartDrawings } from '../../../src/features/terminal/hooks/useChartDrawings.ts';
import {
  DRAWING_STYLES_EVENT,
  drawingTemplatePatch,
  getStyleDefaults,
  pickStyle,
  setTypeDefault,
} from '../../../src/features/terminal/pages/trading/drawingStyles.ts';
import { drawingVisibilityPatch } from '../../../src/features/terminal/lib/chart-plugins/drawing-tools/drawingVisibility.ts';
import type { DrawingLine } from '../../../src/features/terminal/pages/trading/constants.ts';
import { readDrawingCache } from '../../../src/features/terminal/services/drawingPersistence.ts';
import { getFibSettings } from '../../../src/features/terminal/lib/chart-plugins/drawing-tools/fibonacci.ts';
import { getPositionSettings } from '../../../src/features/terminal/lib/chart-plugins/drawing-tools/positionSettings.ts';
import { getRectangleSettings } from '../../../src/features/terminal/lib/chart-plugins/drawing-tools/rectangleSettings.ts';

const mocks = vi.hoisted(() => ({
  userId: 'drawing-user',
  list: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  clear: vi.fn(),
}));
vi.mock('../../../src/features/terminal/services/api.ts', () => ({
  api: {
    chartDrawings: {
      list: mocks.list,
      save: mocks.save,
      remove: mocks.remove,
      clear: mocks.clear,
    },
  },
}));
vi.mock('../../../src/features/terminal/services/store/store.tsx', () => ({
  useAuthStore: Object.assign(
    (select: (state: { user: { id: string } }) => unknown) =>
      select({ user: { id: mocks.userId } }),
    { getState: () => ({ user: { id: mocks.userId } }) },
  ),
}));
const drawing: DrawingLine = {
  id: 'first',
  type: 'trendline',
  price: 100,
  price2: 110,
  time: 1000,
  time2: 2000,
  color: '#2196F3',
  width: 2,
};

describe('last-used toolbar drawing styles', () => {
  beforeEach(() => {
    localStorage.clear();
    mocks.userId = 'drawing-user';
    mocks.list.mockReset().mockResolvedValue([]);
    mocks.save.mockReset().mockResolvedValue(null);
    mocks.remove.mockReset().mockResolvedValue(null);
    mocks.clear.mockReset().mockResolvedValue(null);
  });
  it('keeps cached drawings per symbol across TF changes and ignores a late response for another symbol', async () => {
    localStorage.setItem('oc_drawings:drawing-user:XAUUSD', JSON.stringify([drawing]));
    let release!: (data: DrawingLine[]) => void;
    mocks.list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const hook = renderHook(({ symbol, tf }) => useChartDrawings(symbol, tf), {
      initialProps: { symbol: 'XAUUSD', tf: '5m' },
    });
    expect(hook.result.current.drawings).toEqual([drawing]);
    hook.rerender({ symbol: 'XAUUSD', tf: '1h' });
    expect(mocks.list).toHaveBeenCalledTimes(1);
    hook.rerender({ symbol: 'EURUSD', tf: '1h' });
    expect(hook.result.current.drawings).toEqual([]);
    await act(async () => {
      release([drawing]);
    });
    expect(hook.result.current.drawings).toEqual([]);
    hook.rerender({ symbol: 'XAUUSD', tf: '15m' });
    expect(hook.result.current.drawings).toEqual([drawing]);
    await act(async () => {});
  });
  it("does not show another user's drawings or accept callbacks retained from that account", async () => {
    const hook = renderHook(() => useChartDrawings('ACCOUNT-ISOLATION', '5m'));
    await waitFor(() => expect(mocks.list).toHaveBeenCalled());
    act(() => hook.result.current.addDrawing(drawing));
    const staleAdd = hook.result.current.addDrawing;
    mocks.userId = 'another-user';
    hook.rerender();
    expect(hook.result.current.drawings).toEqual([]);
    mocks.save.mockClear();
    act(() => staleAdd({ ...drawing, id: 'stale' }));
    expect(mocks.save).not.toHaveBeenCalled();
    expect(hook.result.current.drawings).toEqual([]);
    expect(readDrawingCache('ACCOUNT-ISOLATION', 'drawing-user')).toEqual([drawing]);
    await act(async () => {});
  });
  it('shares edits between charts of the same symbol without a stale load wiping them', async () => {
    const first = renderHook(() => useChartDrawings('MULTI-DRAWINGS', '5m'));
    await waitFor(() => expect(mocks.list).toHaveBeenCalled());
    let release!: (data: DrawingLine[]) => void;
    mocks.list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const second = renderHook(() => useChartDrawings('MULTI-DRAWINGS', '1h'));
    act(() => first.result.current.addDrawing(drawing));
    expect(second.result.current.drawings).toEqual([drawing]);
    await act(async () => {
      release([]);
    });
    expect(first.result.current.drawings).toEqual([drawing]);
    expect(second.result.current.drawings).toEqual([drawing]);
  });
  it('shares account drawings across MT5 aliases with the same server identity', async () => {
    const identity = {
      key: '["mt5-server-symbol","icmarkets-demo","XAUUSD"]',
      server: 'ICMarkets-Demo',
      symbol: 'XAUUSD',
      legacySymbols: ['XAUUSD', 'mt5-one:XAUUSD', 'mt5-two:XAUUSD'],
    };
    const first = renderHook(() => useChartDrawings('mt5-one:XAUUSD', '5m', identity));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledWith(identity.key, identity));
    const second = renderHook(() => useChartDrawings('mt5-two:XAUUSD', '1h', identity));

    act(() => first.result.current.addDrawing(drawing));
    expect(second.result.current.drawings).toEqual([drawing]);
    expect(mocks.save).toHaveBeenCalledWith(identity.key, '5m', drawing, identity);
  });
  it('moves pending per-tab edits into the canonical account drawing draft', async () => {
    const identity = {
      key: '["mt5-server-symbol","offline-test","XAUUSD"]',
      server: 'ICMarkets-Demo',
      symbol: 'XAUUSD',
      legacySymbols: ['XAUUSD', 'mt5-one:XAUUSD'],
    };
    const clientId = sessionStorage.getItem('zonetrading.drawing-client');
    const oldDraftKey = `zonetrading.drawings.draft.${clientId}.${JSON.stringify([
      mocks.userId,
      'mt5-one:XAUUSD',
    ])}`;
    const canonicalDraftKey = `zonetrading.drawings.draft.${clientId}.${JSON.stringify([
      mocks.userId,
      identity.key,
    ])}`;
    const canonicalCacheKey = `zonetrading.drawings.cache.${JSON.stringify([
      mocks.userId,
      identity.key,
    ])}`;
    const markerKey = `zonetrading.drawings.alias-migration.${JSON.stringify([
      mocks.userId,
      identity.key,
    ])}.mt5-one%3AXAUUSD`;
    const mutation = { id: 'offline', before: null, after: drawing };
    window.localStorage.setItem(
      oldDraftKey,
      JSON.stringify({
        base: { revision: 1, document: { version: 1, drawings: [] } },
        pending: [mutation],
      }),
    );

    const hook = renderHook(() => useChartDrawings('mt5-one:XAUUSD', '5m', identity));

    expect(hook.result.current.drawings).toEqual([drawing]);
    expect(JSON.parse(window.localStorage.getItem(canonicalDraftKey)!).pending).toEqual([
      mutation,
    ]);
    expect(window.localStorage.getItem(markerKey)).toBe('1');
    expect(window.localStorage.getItem(oldDraftKey)).not.toBeNull();
    window.localStorage.removeItem(oldDraftKey);
    window.localStorage.removeItem(canonicalDraftKey);
    window.localStorage.removeItem(canonicalCacheKey);
    window.localStorage.removeItem(markerKey);
  });
  it('round-trips Elliott pivots and labels through persistence, edits and undo/redo', async () => {
    let stored: DrawingLine[] = [];
    mocks.list.mockImplementation(async () => JSON.parse(JSON.stringify(stored)));
    mocks.save.mockImplementation(async (_symbol, _tf, d) => {
      stored = [JSON.parse(JSON.stringify(d))];
    });
    const wave: DrawingLine = {
      ...drawing,
      type: 'path',
      elliottPattern: 'correction',
      textColor: '#abcdef',
      fontSize: 6.5,
      pathPoints: [
        { time: 1000, price: 100 },
        { time: 1200, price: 110 },
        { time: 1500, price: 103 },
        { time: 2000, price: 115 },
      ],
    };
    const hook = renderHook(() => useChartDrawings('ELLIOTT-SAVE', '5m'));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledWith('ELLIOTT-SAVE'));
    act(() => hook.result.current.addDrawing(wave));
    const edited = {
      ...wave,
      pathPoints: wave.pathPoints!.map((p, i) => (i === 1 ? { ...p, price: 112 } : p)),
    };
    act(() => hook.result.current.updateDrawing(edited));
    expect(stored[0]?.pathPoints?.[1]?.price).toBe(112);
    act(() => hook.result.current.undo());
    expect(stored[0]?.pathPoints?.[1]?.price).toBe(110);
    act(() => hook.result.current.redo());
    expect(stored[0]?.pathPoints?.[1]?.price).toBe(112);
    hook.unmount();
    const reloaded = renderHook(() => useChartDrawings('ELLIOTT-SAVE', '1h'));
    await waitFor(() =>
      expect(reloaded.result.current.drawings[0]).toMatchObject(edited),
    );
    expect(getStyleDefaults().path ?? {}).not.toHaveProperty('pathPoints');
  });
  it('automatically remembers rich appearance edits across charts and reloads without carrying anchors or object state', async () => {
    const hook = renderHook(() => useChartDrawings('EURUSD', '5m'));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledWith('EURUSD'));
    act(() => hook.result.current.addDrawing(drawing));
    const edited = {
      ...drawing,
      color: '#123456',
      width: 0.15,
      lineStyle: 'dash-dot' as const,
      fontSize: 8.5,
      textColor: '#abcdef',
      textBg: true,
      textBgColor: '#111111',
      text: 'Old annotation',
      bold: true,
      opacity: 0.6,
      locked: true,
      hidden: true,
      alertEnabled: true,
      zIndex: 20,
      visibility: 'tf' as const,
      createdTf: '5m',
    };
    act(() => hook.result.current.updateDrawing(edited));
    const saved = getStyleDefaults().trendline!;
    expect(saved).toMatchObject({
      color: '#123456',
      width: 0.15,
      lineStyle: 'dash-dot',
      fontSize: 8.5,
      textColor: '#abcdef',
      textBg: true,
      textBgColor: '#111111',
      bold: true,
      opacity: 0.6,
    });
    for (const key of [
      'id',
      'type',
      'time',
      'time2',
      'price',
      'price2',
      'text',
      'locked',
      'hidden',
      'alertEnabled',
      'zIndex',
      'createdTf',
      'visibility',
    ]) {
      expect(saved).not.toHaveProperty(key);
    }
    hook.unmount();
    const next = renderHook(() => useChartDrawings('XAUUSD', '1h'));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledWith('XAUUSD'));
    expect(getStyleDefaults().trendline).toEqual(saved);
    next.unmount();
    mocks.userId = 'another-user';
    expect(getStyleDefaults()).toEqual({});
    mocks.userId = 'drawing-user';
    expect(getStyleDefaults().trendline).toEqual(saved);
  });
  it('keeps the latest tool appearance when moving old objects, toggling locks, or undoing/redoing', async () => {
    const hook = renderHook(() => useChartDrawings('GBPUSD', '5m'));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledWith('GBPUSD'));
    act(() => hook.result.current.addDrawing(drawing));
    act(() =>
      hook.result.current.updateDrawing({ ...drawing, color: '#ff0000', width: 0.5 }),
    );
    const latest = getStyleDefaults().trendline;
    const listener = vi.fn();
    window.addEventListener(DRAWING_STYLES_EVENT, listener);
    act(() => hook.result.current.undo());
    act(() => hook.result.current.redo());
    act(() => hook.result.current.undo());
    act(() =>
      hook.result.current.updateDrawing({
        ...drawing,
        price: 200,
        time: 4000,
        locked: true,
      }),
    );
    expect(getStyleDefaults().trendline).toEqual(latest);
    expect(listener).not.toHaveBeenCalled();
    window.removeEventListener(DRAWING_STYLES_EVENT, listener);
  });
  it('remembers each tool independently and includes position/fibonacci appearance without price levels', async () => {
    const hook = renderHook(() => useChartDrawings('USDJPY', '1m'));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledWith('USDJPY'));
    const rectangle = { ...drawing, id: 'rect', type: 'rectangle' as const };
    const position = {
      ...drawing,
      id: 'position',
      type: 'position' as const,
      side: 'long' as const,
      stopPrice: 90,
      targetPrice: 130,
    };
    act(() => {
      hook.result.current.addDrawing(rectangle);
      hook.result.current.addDrawing(position);
    });
    act(() =>
      hook.result.current.updateDrawing({
        ...rectangle,
        color: '#555555',
        fillColor: '#112233',
        fillOpacity: 0.3,
        width: 3,
      }),
    );
    act(() =>
      hook.result.current.updateDrawing({
        ...position,
        profitColor: '#00aabb',
        lossColor: '#cc1122',
        positionFillOpacity: 0.2,
        positionPriceLineStyle: 'dotted',
        showPositionStats: false,
      }),
    );
    expect(getStyleDefaults()).toMatchObject({
      rectangle: { color: '#555555', fillColor: '#112233', fillOpacity: 0.3, width: 3 },
      position: {
        profitColor: '#00aabb',
        lossColor: '#cc1122',
        positionFillOpacity: 0.2,
        positionPriceLineStyle: 'dotted',
        showPositionStats: false,
      },
    });
    for (const key of ['side', 'stopPrice', 'targetPrice', 'riskPct', 'accountSize']) {
      expect(getStyleDefaults().position).not.toHaveProperty(key);
    }
    const fib = { ...drawing, type: 'fibonacci' as const, fibLevels: [0, 0.5, 0.618, 1] };
    setTypeDefault('fibonacci', fib);
    expect(getStyleDefaults().fibonacci?.fibLevels).toEqual(fib.fibLevels);
    expect(pickStyle(fib).fibLevels).not.toBe(fib.fibLevels);
  });

  it('persists rich Fibonacci styles, restores them on undo/redo and deep-copies defaults', async () => {
    const hook = renderHook(() => useChartDrawings('FIBTEST', '5m'));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledWith('FIBTEST'));
    const fib: DrawingLine = { ...drawing, type: 'fibonacci' };
    act(() => hook.result.current.addDrawing(fib));
    const fibSettings = getFibSettings(fib);
    fibSettings.levels[4] = {
      ...fibSettings.levels[4]!,
      text: 'Golden zone',
      width: 2.5,
      fillStyle: 'gradient',
      fillColor: '#123456',
    };
    fibSettings.restrictTimeframes = true;
    fibSettings.timeframes = ['1h'];
    act(() => hook.result.current.updateDrawing({ ...fib, fibSettings }));
    expect(mocks.save).toHaveBeenLastCalledWith(
      'FIBTEST',
      '5m',
      expect.objectContaining({ fibSettings }),
    );
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings[0]?.fibSettings).toBeUndefined();
    act(() => hook.result.current.redo());
    expect(hook.result.current.drawings[0]?.fibSettings?.levels[4]?.text).toBe(
      'Golden zone',
    );
    const picked = pickStyle({ ...fib, fibSettings });
    picked.fibSettings!.levels[4]!.text = 'Changed copy';
    expect(fibSettings.levels[4]?.text).toBe('Golden zone');
    expect(getStyleDefaults().fibonacci?.fibSettings?.levels[4]?.fillColor).toBe(
      '#123456',
    );
    expect(getStyleDefaults().fibonacci?.fibSettings).toMatchObject({
      restrictTimeframes: false,
      timeframes: [],
    });
    expect(fibSettings.timeframes).toEqual(['1h']);
  });
  it('persists position and rectangle configs with undo while excluding financial inputs and text from defaults', async () => {
    const hook = renderHook(() => useChartDrawings('STYLECONFIG', '5m'));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledWith('STYLECONFIG'));
    const position: DrawingLine = {
      ...drawing,
      type: 'position',
      stopPrice: 90,
      targetPrice: 130,
      accountSize: 9999,
      riskPct: 10,
      positionSettings: getPositionSettings(drawing),
    };
    position.positionSettings!.restrictTimeframes = true;
    position.positionSettings!.timeframes = ['5m'];
    act(() => hook.result.current.addDrawing(position));
    const edit = {
      ...position,
      extendFromCurrent: true,
      extendBars: 23,
      positionSettings: { ...position.positionSettings!, fontSize: 16, labelPadding: 12 },
    };
    act(() => hook.result.current.updateDrawing(edit));
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings[0]?.extendFromCurrent).toBeUndefined();
    act(() => hook.result.current.redo());
    expect(hook.result.current.drawings[0]).toMatchObject({
      extendBars: 23,
      positionSettings: { fontSize: 16 },
    });
    const style = getStyleDefaults().position!;
    expect(style.positionSettings).toMatchObject({
      restrictTimeframes: false,
      timeframes: [],
      fontSize: 16,
    });
    for (const key of [
      'accountSize',
      'riskPct',
      'stopPrice',
      'targetPrice',
      'quantity',
      'lotSize',
      'side',
    ]) {
      expect(style).not.toHaveProperty(key);
    }
    const rect: DrawingLine = {
      ...drawing,
      type: 'rectangle',
      text: 'Private note',
      rectangleSettings: { ...getRectangleSettings(drawing), cornerRadius: 8 },
    };
    act(() => hook.result.current.addDrawing(rect));
    const rectStyle = pickStyle(rect);
    rectStyle.rectangleSettings!.cornerRadius = 40;
    expect(rect.rectangleSettings?.cornerRadius).toBe(8);
    expect(rectStyle).not.toHaveProperty('text');
  });
  it('undoes timeframe edits and template application without copying visibility into future drawings', async () => {
    const hook = renderHook(() => useChartDrawings('COMMONDRAWING', '5m'));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledWith('COMMONDRAWING'));
    act(() => hook.result.current.addDrawing(drawing));
    act(() =>
      hook.result.current.updateDrawing({
        ...drawing,
        ...drawingVisibilityPatch(drawing, []),
      }),
    );
    expect(hook.result.current.drawings[0]?.visibleTimeframes).toEqual([]);
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings[0]?.visibleTimeframes).toBeUndefined();
    act(() => hook.result.current.redo());
    const hidden = hook.result.current.drawings[0]!;
    act(() =>
      hook.result.current.updateDrawing({
        ...hidden,
        ...drawingTemplatePatch(hidden, { color: '#123456', width: 3 }),
      }),
    );
    expect(hook.result.current.drawings[0]).toMatchObject({
      color: '#123456',
      visibleTimeframes: [],
      price: 100,
      time: 1000,
    });
    expect(getStyleDefaults().trendline).not.toHaveProperty('visibleTimeframes');
    act(() => hook.result.current.undo());
    expect(hook.result.current.drawings[0]).toMatchObject({
      color: drawing.color,
      visibleTimeframes: [],
    });
    act(() => hook.result.current.redo());
    expect(hook.result.current.drawings[0]?.color).toBe('#123456');
  });
});
