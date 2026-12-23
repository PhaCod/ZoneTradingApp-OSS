import { describe, expect, it } from 'vitest';
import {
  buildHtfSet,
  htfSlots,
  htfScene,
  nyDayWindow,
  type HtfSlot,
} from '../../../../src/features/terminal/lib/overlay-indicators/htfCandles.ts';
import { normalizeOverlay } from '../../../../src/features/terminal/lib/overlay-indicators/settings.ts';
import type { IctBar } from '../../../../src/features/terminal/lib/ict/engine.ts';
const values = normalizeOverlay('ICT_HTF', null);
const slot: HtfSlot = { slot: 1, tf: '60', seconds: 3600, count: 4 };
const bar = (
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
): IctBar => ({ time, open, high, low, close, volume: 100 });
describe('independent HTF candles', () => {
  it('filters invalid/equal/lower timeframes and honors the set limit', () => {
    expect(htfSlots(values, 900).map((s) => s.tf)).toEqual(['60', '240']);
    expect(htfSlots({ ...values, cfg_max_sets: 1 }, 300).map((s) => s.tf)).toEqual([
      '15',
    ]);
    expect(htfSlots({ ...values, tf_htf1: '7' }, 300).some((s) => s.tf === '7')).toBe(
      false,
    );
  });
  it('builds second-based HTF candles from existing chart bars without requesting more tick history', () => {
    const main = Array.from({ length: 12 }, (_, i) =>
      bar(i, 10 + i, 12 + i, 9 + i, 11 + i),
    );
    const result = buildHtfSet(
      { ...slot, tf: '5S', seconds: 5, count: 3 },
      [],
      [],
      main,
      1,
      1,
      11.5,
      values,
    );
    expect(result.candles).toHaveLength(3);
    expect(result.candles[0]).toMatchObject({
      time: 0,
      open: 10,
      high: 16,
      low: 9,
      close: 15,
    });
    expect(result.candles[2]).toMatchObject({ time: 10, high: 23, close: 22 });
  });
  it('never borrows future OHLC from a fetched forming HTF candle', () => {
    const history = [bar(0, 10, 99, 1, 88), bar(3600, 11, 999, 0, 888)];
    const main = [bar(0, 10, 11, 9, 10.5), bar(300, 10.5, 12, 10, 11.5)];
    const first = buildHtfSet(slot, history, [], main, 300, 300, 600, values);
    expect(first.candles).toHaveLength(1);
    expect(first.candles[0]).toMatchObject({ open: 10, high: 12, low: 9, close: 11.5 });
    const next = buildHtfSet(
      slot,
      history,
      [],
      [...main, bar(3600, 11, 15, 10, 14)],
      300,
      300,
      3700,
      values,
    );
    expect(next.candles[0]).toMatchObject({ high: 99, low: 1, close: 88 });
    expect(next.candles[1]).toMatchObject({ open: 11, high: 15, low: 10, close: 14 });
    expect(buildHtfSet(slot, history, [], main, 300, 300, 600, values)).toEqual(first);
    expect(history[0]!.high).toBe(99);
  });
  it('uses completed lower bars to fill the earlier part of a forming candle', () => {
    const history = [bar(0, 10, 999, 0, 999)];
    const lower = [bar(0, 10, 16, 8, 15), bar(300, 15, 99, 0, 99)];
    const main = [bar(300, 15, 17, 14, 16)];
    expect(
      buildHtfSet(slot, history, lower, main, 300, 60, 400, values).candles[0],
    ).toMatchObject({ open: 10, high: 17, low: 8, close: 16 });
  });
  it('honors NY custom daily opens across DST, independent of local browser timezone', () => {
    const start = Date.parse('2026-03-07T13:30:00Z') / 1000;
    const end = Date.parse('2026-03-08T12:30:00Z') / 1000;
    expect(nyDayWindow(start + 3600, 510)).toEqual([start, end]);
    const fall = Date.parse('2026-11-01T04:00:00Z') / 1000;
    expect(nyDayWindow(fall + 3600, 0)).toEqual([fall, fall + 25 * 3600]);
  });
  it('places completed/current candles and labels beyond the live/replay bar with editable spacing', () => {
    const main = [bar(0, 10, 11, 9, 10.5), bar(300, 10.5, 12, 10, 11.5)];
    const set = buildHtfSet(
      slot,
      [bar(0, 10, 99, 1, 88)],
      [],
      main,
      300,
      300,
      600,
      values,
    );
    const scene = htfScene(
      [set],
      main,
      { ...values, cfg_offset: 15, cfg_daily_name: true },
      600,
    );
    expect(scene.boxes.some((b) => b.left === 16 && b.right === 18)).toBe(true);
    expect(scene.texts.some((t) => t.text === '1H')).toBe(true);
    expect(scene.texts.some((t) => t.text === '50:00')).toBe(true);
    expect(scene.lines[0]!.width).toBe(0.5);
  });
  it('draws separate upper and lower wicks without a line through bullish, bearish or doji bodies', () => {
    for (const [open, close] of [
      [10, 12],
      [12, 10],
      [11, 11],
    ] as const) {
      const main = [bar(0, open, 15, 8, close)];
      const set = {
        ...slot,
        candles: [
          { ...main[0]!, end: 3600, openTime: 0, highTime: 0, lowTime: 0, closeTime: 0 },
        ],
      };
      const scene = htfScene(
        [set],
        main,
        { ...values, cfg_fvg_show: false, cfg_vi_show: false, cfg_trace_show: false },
        600,
      );
      expect(scene.lines).toHaveLength(2);
      expect(scene.lines[0]).toMatchObject({ y1: 15, y2: Math.max(open!, close!) });
      expect(scene.lines[1]).toMatchObject({ y1: Math.min(open!, close!), y2: 8 });
      expect(
        scene.lines.some(
          (l) =>
            Math.max(l.y1, l.y2) > Math.max(open!, close!) &&
            Math.min(l.y1, l.y2) < Math.min(open!, close!),
        ),
      ).toBe(false);
    }
  });
});
