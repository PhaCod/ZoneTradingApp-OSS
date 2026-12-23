import { describe, expect, it, vi } from 'vitest';
import { PineSession } from '../../../src/features/pine/runtime/session.ts';
import { PineClient } from '../../../src/features/pine/runtime/client.ts';
import { PINE_TIMEOUT_MS } from '../../../src/features/pine/runtime/limits.ts';
import { pineBars } from '../../../src/features/pine/runtime/bars.ts';
import { builtinPineSource } from '../../../src/features/pine/sources/catalog.ts';
import { builtinIndicators } from '../../../src/features/indicators/registry/builtins.ts';
import { createIndicator } from '../../../src/features/indicators/registry/index.ts';
import type { PineRequest } from '../../../src/features/pine/runtime/types.ts';
import type { JsonObject } from '../../../src/shared/types/json.ts';

const candles = Array.from({ length: 260 }, (_, index) => {
  const close = 2000 + Math.sin(index * 0.47) * 15 + index * 0.14;

  return {
    time: 1700000000 + index * 60,
    open: close - Math.cos(index),
    high: close + 4,
    low: close - 3,
    close,
    volume: index % 9 === 0 ? 0 : 20 + (index % 25),
  };
});
const request = (source: string, bars = pineBars(candles)): PineRequest => ({
  rid: 1,
  type: 'run',
  source,
  bars,
  meta: { ticker: 'XAUUSD', tickerid: 'XAUUSD', tfSeconds: 60 },
});

describe('imported Pine runtime', () => {
  it.each(builtinIndicators.map((definition) => [definition.id]))(
    'matches saved native output for %s, including seeds and missing volume',
    async (id) => {
      const definition = builtinIndicators.find((entry) => entry.id === id)!;
      for (const options of [
        {},
        { period: 7, fast: 5, slow: 13, signal: 4, smoothing: 4, deviations: 3 },
      ] as JsonObject[]) {
        const instance = createIndicator(id);
        instance.inputs = { ...instance.inputs, ...options };
        const source = await builtinPineSource(instance);
        const result = new PineSession().execute(request(source!.source));
        expect(result.errors).toBeUndefined();
        const expected = definition.calculate(candles, instance.inputs, instance.style);
        expect(result.outputs?.plots.length).toBe(expected.length);
        for (const plot of expected) {
          const actual = result.outputs!.plots.find((entry) => entry.title === plot.id)!;
          const points = Array.from(actual.values, (value, i) => ({
            time: candles[i]!.time,
            value,
          })).filter((point) => Number.isFinite(point.value));
          expect(points.length, plot.id).toBe(plot.points.length);
          points.forEach((point, i) => {
            expect(point.time).toBe(plot.points[i]!.time);
            expect(point.value, `${plot.id} bar ${i}`).toBeCloseTo(
              plot.points[i]!.value,
              7,
            );
          });
        }
      }
    },
  );

  it('rolls back forming state, commits once, and rebuilds on prepended history', () => {
    const source =
      '//@version=6\nindicator("State", overlay=true)\nvar float total = 0\ntotal += close\nplot(total, "Total")';
    const session = new PineSession();
    const initial = request(source, pineBars(candles.slice(0, 20)));
    initial.lastForming = true;
    session.execute(initial);
    initial.bars!.c[19] = 2200;
    const tick = session.execute(initial);
    const freshTick = new PineSession().execute(initial);
    expect(tick.outputs?.plots[0]?.values).toEqual(freshTick.outputs?.plots[0]?.values);
    const appended = { ...initial, bars: pineBars(candles.slice(0, 21)) };
    appended.bars.c[19] = 2200;
    expect(session.execute(appended).outputs?.plots[0]?.values).toEqual(
      new PineSession().execute(appended).outputs?.plots[0]?.values,
    );
    const replaced = request(source, pineBars(candles.slice(5, 25)));
    expect(session.execute(replaced).outputs?.plots[0]?.values).toEqual(
      new PineSession().execute(replaced).outputs?.plots[0]?.values,
    );
  });

  it('exports drawings, tables, fills, candles, alerts and simulated strategy reports', () => {
    const source = `//@version=6
indicator("Objects", overlay=true)
p = plot(close, "Close")
q = plot(open, "Open")
fill(p, q, color.new(color.blue, 80))
plotcandle(open, high, low, close)
if barstate.islast
    line.new(bar_index - 1, close[1], bar_index, close)
    box.new(bar_index - 1, high, bar_index, low)
    label.new(bar_index, close, "Test")
    var table board = table.new(position.top_right, 1, 1)
    table.cell(board, 0, 0, "Value")
alertcondition(close > open, "Up", "Up candle")`;
    const result = new PineSession().execute(request(source));
    expect(result.errors).toBeUndefined();
    expect(result.outputs?.drawings).toMatchObject({
      lines: [expect.any(Object)],
      boxes: [expect.any(Object)],
      labels: [expect.any(Object)],
      tables: [expect.any(Object)],
    });
    expect(result.outputs?.fills).toHaveLength(1);
    expect(result.outputs?.candles).toHaveLength(1);
    expect(result.outputs?.alerts.length).toBeGreaterThan(0);
    const strategy = new PineSession().execute(
      request(
        '//@version=6\nstrategy("Simulated", overlay=true, initial_capital=100000)\nif bar_index == 1\n    strategy.entry("Long", strategy.long, qty=1)\nif bar_index == 5\n    strategy.close("Long")',
      ),
    );
    expect(strategy.errors).toBeUndefined();
    expect(strategy.outputs?.strategy?.trades).toHaveLength(1);
  });

  it.each([
    'plot(close.constructor)',
    'plot(close.__proto__)',
    'plot(globalThis.fetch(close))',
    'plot(eval("1"))',
  ])('does not expose JS or prototype access: %s', (expression) => {
    const result = new PineSession().execute(
      request(`//@version=6\nindicator("No JS")\n${expression}`),
    );
    expect(result.ok).toBe(false);
  });

  it('returns line diagnostics and keeps a fresh run usable after a failed script', () => {
    const session = new PineSession();
    expect(
      session.execute(request('//@version=6\nindicator("Invalid")\nplot(missing)')),
    ).toMatchObject({ ok: false, errors: [{ line: 3 }] });
    expect(
      session.execute(request('//@version=6\nindicator("Valid")\nplot(close)')).ok,
    ).toBe(true);
  });

  it('rejects oversized allocations before calling the source library', () => {
    expect(
      new PineSession().execute(
        request(
          '//@version=6\nindicator("Bounded")\na = array.new_float(1000000000)\nplot(close)',
        ),
      ),
    ).toMatchObject({
      ok: false,
      errors: [{ message: expect.stringContaining('allocation exceeds') }],
    });
  });

  it('terminates timed-out workers, resolves pending work and can start a new worker', async () => {
    vi.useFakeTimers();
    const port = {
      postMessage: vi.fn(),
      terminate: vi.fn(),
      onmessage: null,
      onerror: null,
    } as unknown as Worker;
    const factory = vi.fn(() => port);
    const client = new PineClient(factory);
    const pending = client.request({ type: 'compile', source: 'indicator("Test")' });
    await vi.advanceTimersByTimeAsync(PINE_TIMEOUT_MS);
    expect(await pending).toMatchObject({
      ok: false,
      errors: [{ message: expect.stringContaining('time limit') }],
    });
    expect(port.terminate).toHaveBeenCalledOnce();
    const next = client.request({ type: 'compile', source: 'indicator("Next")' });
    expect(factory).toHaveBeenCalledTimes(2);
    client.dispose();
    expect((await next).ok).toBe(false);
    vi.useRealTimers();
  });
});
