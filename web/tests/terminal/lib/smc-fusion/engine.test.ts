import { expect, it } from 'vitest';
import { normalizeOverlay } from '../../../../src/features/terminal/lib/overlay-indicators/settings.ts';
import {
  FusionEngine,
  FusionRuntime,
} from '../../../../src/features/terminal/lib/smc-fusion/engine.ts';
import { STRATEGIES } from '../../../../src/features/terminal/lib/smc-fusion/settings.ts';
import type { IctBar } from '../../../../src/features/terminal/lib/ict/engine.ts';
export function testBars(length = 600): IctBar[] {
  let seed = 12345;
  let price = 100;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;

    return seed / 4294967296;
  };

  return Array.from({ length }, (_, i) => {
    const open = price + (random() < 0.1 ? (random() - 0.5) * 6 : 0);
    const close = open + (random() - 0.5) * 5;
    price = close;

    return {
      time: 1700000100 + i * 300,
      open,
      close,
      high: Math.max(open, close) + random() * 2,
      low: Math.min(open, close) - random() * 2,
      volume: Math.round(random() * 100),
    };
  });
}
const values = normalizeOverlay('SMC_FUSION', { requireFVGConfirm: false });
it('produces finite weighted confluences and valid risk levels from the 17-strategy engine', () => {
  const engine = new FusionRuntime(values, 300, 0.01).update(testBars());
  expect(engine.zones.length).toBeGreaterThan(0);
  for (const z of engine.zones) {
    expect(z.count).toBeGreaterThanOrEqual(3);
    expect(
      z.names
        .split('+')
        .every((name) => STRATEGIES.includes(name as (typeof STRATEGIES)[number])),
    ).toBe(true);
    expect(
      [z.top, z.bottom, z.entry, z.sl, z.tp1, z.tp2, z.atr, z.score].every(
        Number.isFinite,
      ),
    ).toBe(true);
    expect(z.top).toBeGreaterThanOrEqual(z.bottom);
    expect(z.buy ? z.entry - z.sl : z.sl - z.entry).toBeGreaterThan(0);
    expect(z.buy ? z.tp1 - z.entry : z.entry - z.tp1).toBeGreaterThan(0);
    expect(z.buy ? z.tp2 - z.tp1 : z.tp1 - z.tp2).toBeGreaterThan(0);
  }
});
it('has no future-candle dependency: incremental closes and complete history produce identical signals', () => {
  const bars = testBars(260);
  const incremental = new FusionRuntime(values, 300, 0.01);
  for (let end = 1; end <= bars.length; end++) {
    incremental.update(bars.slice(0, end));
  }
  const complete = new FusionRuntime(values, 300, 0.01).update(bars);
  expect(incremental.engine.zones).toEqual(complete.zones);
  expect(incremental.engine.breaks).toEqual(complete.breaks);
  const prefix = new FusionRuntime(values, 300, 0.01).update(bars.slice(0, 120));
  expect(prefix.breaks).toEqual(complete.breaks.filter((b) => b.end <= bars[119]!.time));
  expect(
    prefix.zones.map((z) => ({ time: z.accepted, entry: z.entry, names: z.names })),
  ).toEqual(
    complete.zones
      .filter((z) => z.accepted <= bars[119]!.time)
      .map((z) => ({ time: z.accepted, entry: z.entry, names: z.names })),
  );
});
it('does not recalculate strategies on unchanged ticks and rebuilds after corrected history or rewind', () => {
  const bars = testBars(200);
  const runtime = new FusionRuntime(values, 300, 0.01);
  const engine = runtime.update(bars);
  for (let i = 0; i < 25; i++) {
    runtime.update(bars.map((bar) => ({ ...bar })));
  }
  expect(runtime.engine).toBe(engine);
  expect(engine.processed).toBe(200);
  expect(runtime.update(bars, true)).toBe(engine);
  const historicalCorrection = bars.map((bar) => ({ ...bar }));
  historicalCorrection[50]!.high += 1;
  expect(runtime.update(historicalCorrection, true)).not.toBe(engine);
  const corrected = bars.map((bar) => ({ ...bar }));
  corrected[199]!.close += 0.1;
  expect(runtime.update(corrected)).not.toBe(engine);
  expect(runtime.engine.processed).toBe(200);
  const rewound = runtime.update(bars.slice(0, 100));
  expect(rewound.bars).toHaveLength(100);
});
it('zero weights disable strategies and impossible sessions emit no signals', () => {
  const off = normalizeOverlay(
    'SMC_FUSION',
    Object.fromEntries(STRATEGIES.map((name) => ['weight' + name, 0])),
  );
  expect(new FusionRuntime(off, 300, 0.01).update(testBars()).zones).toEqual([]);
  const invalid = normalizeOverlay('SMC_FUSION', {
    useSession: true,
    sessionStart: '99:99',
  });
  expect(new FusionRuntime(invalid, 300, 0.01).update(testBars()).zones).toEqual([]);
});
it('confirms pending signals only on available candles and keeps at most one active projection', () => {
  const runtime = new FusionRuntime(normalizeOverlay('SMC_FUSION', null), 300, 0.01);
  const bars = testBars();
  for (let end = 50; end <= bars.length; end += 10) {
    const engine = runtime.update(bars.slice(0, end));
    expect(engine.zones.filter((z) => z.active).length).toBeLessThanOrEqual(1);
    expect(engine.zones.every((z) => z.accepted <= bars[end - 1]!.time)).toBe(true);
  }
});
it('uses daily session VWAP, rolling ATR and closed pivot confirmation without invalid early indices', () => {
  const engine = new FusionEngine(values, 300, 0.01);
  engine.append({
    time: 1700000100,
    open: 99,
    high: 103,
    low: 97,
    close: 100,
    volume: 2,
  });
  engine.append({
    time: 1700000400,
    open: 100,
    high: 106,
    low: 100,
    close: 103,
    volume: 1,
  });
  expect(engine.vwap).toEqual([100, 101]);
  engine.append({
    time: 1700086500,
    open: 120,
    high: 126,
    low: 120,
    close: 123,
    volume: 10,
  });
  expect(engine.vwap[2]).toBe(123);
  expect(engine.breaks).toEqual([]);
});
it('bounds retained history without rebuilding on each slide of the configured history window', () => {
  const runtime = new FusionRuntime(
    normalizeOverlay('SMC_FUSION', { maxBars: 100 }),
    300,
    0.01,
  );
  const bars = testBars(450);
  runtime.update(bars.slice(0, 100));
  const engine = runtime.engine;
  runtime.update(bars.slice(1, 101));
  expect(runtime.engine).toBe(engine);
  expect(engine.processed).toBe(101);
  for (let end = 102; end < bars.length; end++) {
    runtime.update(bars.slice(0, end));
  }
  expect(runtime.engine.bars.length).toBeLessThanOrEqual(202);
});
