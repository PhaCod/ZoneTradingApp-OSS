import { describe, expect, it, vi } from 'vitest';
import type {
  DataChangedHandler,
  IChartApi,
  ISeriesApi,
  Time,
  UTCTimestamp,
} from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import {
  SessionBreaks,
  type SessionBreaksOptions,
} from '../../../../../src/features/terminal/lib/chart-plugins/session-breaks/session-breaks.ts';
import { sessionBreakSchedule } from '../../../../../src/features/terminal/pages/trading/sessionBreakSchedule.ts';

const sec = (iso: string) => (Date.parse(iso) / 1000) as UTCTimestamp;

function harness(times: string[], options: Partial<SessionBreaksOptions>) {
  let data = times.map((iso) => ({ time: sec(iso), value: 100 }));
  const listeners = new Set<DataChangedHandler>();
  const plugin = new SessionBreaks(options);
  const chart = {
    timeScale: () => ({ timeToCoordinate: (time: Time) => Number(time) }),
  } as unknown as IChartApi;
  const series = {
    data: () => data,
    subscribeDataChanged: (fn: DataChangedHandler) => listeners.add(fn),
    unsubscribeDataChanged: (fn: DataChangedHandler) => listeners.delete(fn),
  } as unknown as ISeriesApi<'Line'>;
  const requestUpdate = vi.fn();
  plugin.attached({ chart, series, requestUpdate });

  return {
    plugin,
    listeners,
    requestUpdate,
    set(times: string[], scope: 'full' | 'update') {
      data = times.map((iso) => ({ time: sec(iso), value: 100 }));
      for (const listener of listeners) {
        listener(scope);
      }
    },
  };
}

describe('trading session breaks', () => {
  it.each([1, 2])(
    'keeps a 0.5 px stroke at device pixel ratio %s and honors dot patterns',
    (ratio) => {
      const { plugin } = harness(['2026-10-26T23:55:00Z', '2026-10-27T00:00:00Z'], {
        width: 0.5,
        dash: [1, 3],
      });
      plugin.updateAllViews();
      const ctx = {
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        setLineDash: vi.fn(),
        lineWidth: 0,
        globalAlpha: 1,
      };
      plugin
        .paneViews()[0]!
        .renderer()!
        .draw({
          useBitmapCoordinateSpace: (draw: (scope: unknown) => void) =>
            draw({
              context: ctx,
              horizontalPixelRatio: ratio,
              verticalPixelRatio: ratio,
              bitmapSize: { width: 1000, height: 600 },
            }),
        } as unknown as CanvasRenderingTarget2D);
      expect(ctx.lineWidth).toBe(1);
      expect(ctx.globalAlpha).toBe(1);
      expect(ctx.moveTo).toHaveBeenCalledWith(expect.any(Number), 0);
      expect(ctx.setLineDash).toHaveBeenCalledWith([ratio, 3 * ratio]);
    },
  );
  it('marks daily market reopen and weekends once without splitting the same session at UTC midnight', () => {
    const times = [
      '2026-10-22T20:55:00Z',
      '2026-10-22T22:00:00Z',
      '2026-10-23T00:00:00Z',
      '2026-10-23T12:00:00Z',
      '2026-10-25T22:00:00Z',
    ];
    const { plugin } = harness(
      times,
      sessionBreakSchedule({ symbol: 'XAUUSDm', category: 'STANDARD' }),
    );
    expect(plugin.breakTimes()).toEqual([sec(times[1]!), sec(times[4]!)]);
  });
  it('moves the FX boundary with New York daylight saving', () => {
    for (const times of [
      ['2026-03-06T21:55:00Z', '2026-03-06T22:00:00Z'],
      ['2026-03-09T20:55:00Z', '2026-03-09T21:00:00Z'],
    ]) {
      const { plugin } = harness(times, sessionBreakSchedule({ symbol: 'EURUSD' }));
      expect(plugin.breakTimes()).toEqual([sec(times[1]!)]);
    }
  });
  it('uses exchange opening time independently of chart display time zone', () => {
    const times = [
      '2026-10-26T01:55:00Z',
      '2026-10-26T02:00:00Z',
      '2026-10-26T17:00:00Z',
      '2026-10-27T02:00:00Z',
    ];
    const options = sessionBreakSchedule({
      symbol: 'TEST',
      timeZone: 'Asia/Bangkok',
      openTime: '09:00:00',
    });
    const { plugin } = harness(times, options);
    expect(plugin.breakTimes()).toEqual([sec(times[1]!), sec(times[3]!)]);
    const fixed = harness(
      times,
      sessionBreakSchedule({ timeZone: 'UTC+7', openTime: '09:00' }),
    );
    expect(fixed.plugin.breakTimes()).toEqual(plugin.breakTimes());
  });
  it('keeps US equity premarket in its prior session and treats crypto as UTC days', () => {
    const times = [
      '2026-10-26T12:00:00Z',
      '2026-10-26T13:30:00Z',
      '2026-10-27T00:00:00Z',
      '2026-10-27T13:30:00Z',
    ];
    expect(
      harness(times, sessionBreakSchedule({ category: 'STOCK' })).plugin.breakTimes(),
    ).toEqual([sec(times[1]!), sec(times[3]!)]);
    expect(
      harness(
        times,
        sessionBreakSchedule({ symbol: 'BTCUSD', category: 'CRYPTO' }),
      ).plugin.breakTimes(),
    ).toEqual([sec(times[2]!)]);
  });
  it('updates incrementally on live candles, rebuilds after rewind, and removes subscriptions on detach', () => {
    const times = ['2026-10-26T20:55:00Z', '2026-10-26T22:00:00Z'];
    const state = harness(times.slice(0, 1), { sessionStart: 'ny-1700' });
    state.set(times, 'update');
    state.set(times, 'update');
    expect(state.plugin.breakTimes()).toEqual([sec(times[1]!)]);
    state.set(times.slice(0, 1), 'full');
    expect(state.plugin.breakTimes()).toEqual([]);
    state.set(times, 'update');
    expect(state.plugin.breakTimes()).toEqual([sec(times[1]!)]);
    state.plugin.detached();
    expect(state.listeners.size).toBe(0);
  });
  it('renders the saved color and width at device pixel ratio without affecting price scale', () => {
    const { plugin } = harness(['2026-10-26T23:55:00Z', '2026-10-27T00:00:00Z'], {
      color: '#ab1234',
      width: 3,
    });
    plugin.updateAllViews();
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      setLineDash: vi.fn(),
      strokeStyle: '',
      lineWidth: 0,
    };
    plugin
      .paneViews()[0]!
      .renderer()!
      .draw({
        useBitmapCoordinateSpace: (draw: (scope: unknown) => void) =>
          draw({
            context: ctx,
            horizontalPixelRatio: 2,
            verticalPixelRatio: 2,
            bitmapSize: { width: 1000, height: 600 },
          }),
      } as unknown as CanvasRenderingTarget2D);
    expect(ctx.strokeStyle).toBe('#ab1234');
    expect(ctx.lineWidth).toBe(6);
    expect(ctx.lineTo).toHaveBeenCalledWith(expect.any(Number), 600);
    expect(ctx.stroke).toHaveBeenCalledTimes(1);
  });
});
