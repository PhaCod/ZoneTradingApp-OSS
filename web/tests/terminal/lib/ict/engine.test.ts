import { describe, expect, it } from 'vitest';
import {
  IctEngine,
  newIctState,
  type IctBar,
  type IctContext,
} from '../../../../src/features/terminal/lib/ict/engine.ts';
import { IctRuntime } from '../../../../src/features/terminal/lib/ict/primitive.ts';
import {
  ICT_DEFAULT_INPUTS,
  normalizeIctSettings,
  type IctInputs,
} from '../../../../src/features/terminal/lib/ict/settings.ts';
import { ICT_INPUTS } from '../../../../src/features/terminal/lib/ict/inputs.ts';
import {
  completedIctBars,
  minuteOpensAtCursor,
  resolveIctSymbol,
  volumeTimeframe,
  aggregateIctBars,
} from '../../../../src/features/terminal/lib/ict/security.ts';

const quiet = {
  showSwingLines: false,
  showPDH_L: false,
  showPWH_L: false,
  showPMH_L: false,
  showSessLiqLines: false,
  showAsiaBg: false,
  showLonBg: false,
  showNyBg: false,
  showMidnightOpen: false,
  showNWOG: false,
  showFvg: false,
  showIfvg: false,
};
const context: IctContext = { seconds: 300, tickSize: 0.1, exchangeZone: 'UTC' };
const bar = (
  time: number,
  high: number,
  low = 0,
  close = (high + low) / 2,
  volume = 100,
): IctBar => ({ time, open: close, high, low, close, volume });

function run(bars: IctBar[], inputs: Partial<IctInputs>, ctx = context) {
  const engine = new IctEngine({ ...quiet, ...inputs }, ctx);
  const state = newIctState();
  bars.forEach((_, i) => engine.step(state, bars, i));

  return { state, scene: engine.scene(state, bars.length - 1) };
}

const gap = [bar(0, 10, 8, 9), bar(300, 13, 9, 12), bar(600, 14, 12, 13)];
describe('ICT Pine port', () => {
  it('preserves all 164 Pine inputs, adds profile opacity and SMT timing, and validates saved values', () => {
    expect(ICT_INPUTS).toHaveLength(166);
    expect(new Set(ICT_INPUTS.map((item) => item.key)).size).toBe(166);
    expect(ICT_DEFAULT_INPUTS).toMatchObject({
      liqPivotLookback: 10,
      asiaTime: '2000-0000',
      sessTimezoneOpt: 'America/New_York',
      bullFvgColor: '#08998133',
      showSmt: false,
    });
    expect(
      normalizeIctSettings({
        inputs: {
          liqPivotLookback: -10,
          vpBins: 200,
          signal_pref: 'bad',
          bslColor: 'bad',
        },
      }).inputs,
    ).toMatchObject({
      liqPivotLookback: 2,
      vpBins: 100,
      signal_pref: 'Close',
      bslColor: '#000000',
    });
  });
  it.each([0, 50, 100])(
    'uses absolute FVG histogram opacity at %s percent',
    (vpOpacity) => {
      const { scene } = run(gap, {
        showFvg: true,
        enableFvgVp: true,
        vpOpacity,
        bullFvgColor: '#ff000010',
        vpMinGapPoints: 0,
      });
      const rows = scene.boxes.filter((b) => b.id.includes(':vp:'));
      expect(rows.length).toBeGreaterThan(0);
      expect(
        rows.every(
          (b) =>
            b.color ===
            `#ff0000${vpOpacity === 0 ? '00' : vpOpacity === 50 ? '80' : 'ff'}`,
        ),
      ).toBe(true);
    },
  );
  it('confirms swing pivots only after their right lookback and deletes them on sweep', () => {
    const bars = [1, 3, 7, 5, 4, 9].map((high, i) => bar(i * 300, high));
    expect(
      run(bars.slice(0, 4), { showSwingLines: true, liqPivotLookback: 2 }).scene.lines,
    ).toEqual([]);
    const confirmed = run(bars.slice(0, 5), { showSwingLines: true, liqPivotLookback: 2 })
      .scene.lines;
    expect(confirmed).toEqual([
      expect.objectContaining({ id: 'bsl', x1: 2, x2: 19, y1: 7 }),
    ]);
    expect(run(bars, { showSwingLines: true, liqPivotLookback: 2 }).scene.lines).toEqual(
      [],
    );
    expect(
      run(bars, { showSwingLines: true, liqPivotLookback: 2, deleteSweptSwing: false })
        .scene.lines[0],
    ).toMatchObject({ y1: 7, x2: 5 });
  });
  it('transitions FVG to IFVG and destroys it on the opposite close', () => {
    const inputs = { showFvg: true, showIfvg: true };
    expect(run(gap, inputs).state.zones[0]).toMatchObject({
      top: 12,
      bottom: 10,
      dir: 1,
      kind: 0,
    });
    const inverted = [...gap, bar(900, 13, 8, 9)];
    expect(run(inverted, inputs).state.zones.find((z) => z.created === 2)).toMatchObject({
      dir: -1,
      kind: 1,
      invert: 3,
    });
    expect(
      run([...inverted, bar(1200, 14, 11, 13)], inputs).state.zones.some(
        (z) => z.created === 2,
      ),
    ).toBe(false);
    expect(
      run([...gap, bar(900, 13, 9, 11)], { ...inputs, signal_pref: 'Wick' }).state
        .zones[0]!.kind,
    ).toBe(1);
    expect(run([...gap, bar(900, 13, 9, 11)], inputs).state.zones[0]!.kind).toBe(0);
  });
  it('rolls back transient intrabar inversions, supports append and reconstructs on replay rewind', () => {
    const runtime = new IctRuntime(
      { ...ICT_DEFAULT_INPUTS, ...quiet, showFvg: true, showIfvg: true },
      context,
    );
    runtime.update(gap, true, context);
    const crossed = [...gap, bar(900, 13, 8, 9)];
    runtime.update(crossed, false, context);
    expect(runtime.scene.boxes.some((b) => b.id.endsWith(':old'))).toBe(true);
    const recovered = [...gap, bar(900, 13, 9, 11)];
    runtime.update(recovered, false, context);
    expect(runtime.scene.boxes.some((b) => b.id.endsWith(':old'))).toBe(false);
    runtime.update(gap, true, context);
    expect(runtime.scene.boxes.find((b) => b.id === 'zone:2')).toMatchObject({
      top: 12,
      bottom: 10,
    });
  });
  it('keeps incremental realtime results equal to rebuilding the same visible history', () => {
    const inputs = {
      ...ICT_DEFAULT_INPUTS,
      liqPivotLookback: 2,
      showEqhl: true,
      eqLookback: 2,
    };
    const runtime = new IctRuntime(inputs, context);
    const bars = Array.from({ length: 30 }, (_, i) =>
      bar(1_700_000_000 + i * 300, 100 + Math.sin(i * 1.7) * 10, 80 + Math.cos(i) * 10),
    );
    for (let i = 1; i <= bars.length; i++) {
      const prefix = bars.slice(0, i);
      runtime.update(prefix, false, context);
      const rebuilt = new IctRuntime(inputs, context);
      rebuilt.update(prefix, true, context);
      expect(runtime.scene).toEqual(rebuilt.scene);
    }
  });
  it('restores previous period extrema and older NWOGs from M1 when the visible chart is short', () => {
    const t = (iso: string) => Date.parse(iso) / 1000;
    const minutes = [
      bar(t('2026-10-23T20:59:00Z'), 110, 90, 100),
      { ...bar(t('2026-10-25T22:03:00Z'), 107, 103), open: 105 },
      bar(t('2026-10-26T00:00:00Z'), 108, 102),
    ];
    const main = [bar(t('2026-10-26T12:00:00Z'), 107, 103)];
    const runtime = new IctRuntime(
      { ...ICT_DEFAULT_INPUTS, ...quiet, showPDH_L: true, showNWOG: true },
      { ...context, minuteBars: minutes },
    );
    runtime.update(main, true, { ...context, minuteBars: minutes });
    expect(runtime.scene.lines.find((line) => line.id === 'pdh')).toMatchObject({
      y1: 107,
    });
    expect(
      runtime.scene.lines
        .filter((line) => line.id.startsWith('nwog:'))
        .map((line) => line.y1),
    ).toEqual([105, 100]);
  });
  it('uses actual lower timeframe volume for profile/POC and the Pine uniform fallback when absent', () => {
    const inputs = { showFvg: true, showIfvg: true, enableFvgVp: true, vpBins: 5 };
    const data = [bar(300, 12, 9, 11.1, 30), bar(360, 12, 9, 10.25, 20)];
    expect(
      run(gap, inputs, { ...context, seconds: 900, vpBars: data }).state.zones[0],
    ).toMatchObject({ profile: [20, 20, 30, 30, 0], total: 100, poc: 30 });
    expect(run(gap, inputs, { ...context, seconds: 900 }).state.zones[0]).toMatchObject({
      profile: [20, 20, 20, 20, 20],
      total: 100,
      poc: 20,
    });
    expect(run(gap, inputs).scene.lines.some((line) => line.id.endsWith(':poc'))).toBe(
      true,
    );
    expect(run(gap, inputs).scene.boxes.some((box) => box.id.includes(':vp:'))).toBe(
      true,
    );
    expect(
      run(gap, inputs, { ...context, seconds: 900 }).scene.boxes.some((box) =>
        box.id.includes(':vp:'),
      ),
    ).toBe(true);
  });
  it.each([1, 5, 15, 30, 60, 300])(
    'renders FVG POC and volume rows below M15 (%s seconds)',
    (seconds) => {
      const bars = gap.map((b, i) => ({ ...b, time: i * seconds }));
      const result = run(
        bars,
        { showFvg: true, enableFvgVp: true, vpBins: 5 },
        { ...context, seconds },
      );
      expect(result.scene.lines.some((l) => l.id.endsWith(':poc'))).toBe(true);
      expect(result.scene.boxes.some((b) => b.id.includes(':vp:'))).toBe(true);
      expect(result.state.zones[0]!.total).toBeGreaterThan(0);
    },
  );
  it("does not hide core FVG boxes when high-resolution volume rows exceed Pine's object limit", () => {
    const bars = Array.from({ length: 13 }, (_, i) =>
      i % 2
        ? bar(i * 300, 13 + Math.floor(i / 2) * 4, 9 + Math.floor(i / 2) * 4)
        : bar(i * 300, 10 + i * 2, 8 + i * 2),
    );
    const result = run(bars, {
      showFvg: true,
      enableFvgVp: true,
      vpBins: 100,
      maxBullFvgCount: 6,
    });
    expect(result.scene.boxes.filter((b) => /^zone:\d+$/.test(b.id))).toHaveLength(6);
    expect(result.scene.boxes.length).toBeGreaterThan(500);
  });
  it('allocates actual lower-bar tick volume within a sub-M15 gap without counting a tick-volume sample twice', () => {
    const data = [bar(300, 10.39, 10.01, 10.2, 90), bar(360, 11.99, 11.61, 11.8, 10)];
    const result = run(
      gap,
      { showFvg: true, enableFvgVp: true, vpBins: 5 },
      { ...context, vpBars: data },
    );
    expect(result.state.zones[0]!.profile[0]).toBeCloseTo(90);
    expect(result.state.zones[0]!.profile[4]).toBeCloseTo(10);
    expect(result.state.zones[0]!.total).toBeCloseTo(100);
    const silent = run(
      gap.map((b) => ({ ...b, volume: 0 })),
      { showFvg: true, enableFvgVp: true },
      { ...context, seconds: 30 },
    );
    expect(silent.scene.lines.some((l) => l.id.endsWith(':poc'))).toBe(false);
  });
  it('uses an exact M1 midnight open and Friday close / Sunday reopen for NWOG', () => {
    const stamp = (iso: string) => Date.parse(iso) / 1000;
    const mo = { ...bar(stamp('2026-10-23T04:00:00Z'), 999, 1), open: 123 };
    const fri = { ...bar(stamp('2026-10-23T20:59:00Z'), 102, 98), close: 100 };
    const sun = { ...bar(stamp('2026-10-25T22:03:00Z'), 110, 101), open: 105 };
    const main = [
      bar(mo.time, 250, 200),
      bar(fri.time, 220, 200),
      bar(sun.time, 210, 190),
    ];
    const result = run(
      main,
      { showMidnightOpen: true, showNWOG: true },
      { ...context, seconds: 60, minuteBars: [mo, fri, sun] },
    );
    expect(result.state.midnight[0]!.y1).toBe(123);
    expect(result.state.nwog.map((line) => line.y1)).toEqual([105, 100]);
  });
  it("moves previous-day levels at the market's daily rollover, independently of display time", () => {
    const t = (iso: string) => Date.parse(iso) / 1000;
    const bars = [
      bar(t('2026-10-22T20:00:00Z'), 110, 90),
      bar(t('2026-10-22T22:00:00Z'), 105, 95),
      bar(t('2026-10-23T00:00:00Z'), 104, 96),
    ];
    const result = run(
      bars,
      { showPDH_L: true },
      { ...context, sessionZone: 'America/New_York', sessionOpen: 1020 },
    );
    expect(result.state.htf.pdh).toMatchObject({ y1: 110, x1: 0 });
    expect(result.state.htf.pdl).toMatchObject({ y1: 90, x1: 0 });
  });
  it('draws overnight session ranges and honors separate history limits', () => {
    const t = Date.parse('2026-10-22T00:00:00Z') / 1000;
    const bars = [0, 1, 2, 3, 4, 24, 25, 26, 27, 28].map((hours) =>
      bar(t + hours * 3600, 100 + hours, 90),
    );
    const result = run(bars, {
      showAsiaBg: true,
      asiaMaxHist: 1,
      showSessLiqLines: true,
      showAsiaLiq: true,
    });
    expect(result.state.sessions.asia!.boxes).toHaveLength(1);
    expect(result.state.sessions.asia!.high).toBeDefined();
    expect(result.state.sessions.asia!.boxes[0]!.x1).toBeGreaterThan(0);
  });
  it('compares real confirmed correlated pivots for SMT and never substitutes a missing symbol', () => {
    const main = [1, 2, 5, 3, 2, 1, 2, 6, 3, 2].map((h, i) => bar(i * 300, h));
    const corr = [1, 2, 7, 3, 2, 1, 2, 6, 3, 2].map((h, i) => bar(i * 300, h));
    expect(
      run(main, { showSmt: true, smtLookback: 2 }, { ...context, correlated: corr }).state
        .smt,
    ).toEqual([expect.objectContaining({ x1: 2, x2: 7, y1: 5, y2: 6 })]);
    expect(run(main, { showSmt: true, smtLookback: 2 }).state.smt).toEqual([]);
    expect(resolveIctSymbol('OANDA:XAGUSD', ['XAUUSDm', 'XAGUSDm'])).toBe('XAGUSDm');
    expect(resolveIctSymbol('OANDA:XAGUSD', ['XAUUSDm'])).toBe(null);
  });
  it('never uses future highs/lows/closes and keeps partial M1 opens free of future OHLC', () => {
    const bars = [bar(0, 200), bar(60, 999), bar(120, 9999)];
    expect(completedIctBars(bars, 60, 90)).toEqual(bars.slice(0, 1));
    expect(minuteOpensAtCursor(bars, 90)).toEqual([
      bars[0],
      {
        ...bars[1],
        high: bars[1]!.open,
        low: bars[1]!.open,
        close: bars[1]!.open,
        volume: 0,
      },
    ]);
    expect(completedIctBars(bars, 60, 60)).toEqual(bars.slice(0, 1));
    expect(volumeTimeframe(ICT_DEFAULT_INPUTS, 3600)).toBe(300);
    expect(
      volumeTimeframe({ ...ICT_DEFAULT_INPUTS, autoVpTf: false, customVpTf: '3' }, 900),
    ).toBe(180);
    expect(aggregateIctBars(bars, 180)).toEqual([
      expect.objectContaining({ time: 0, high: 9999, volume: 300 }),
    ]);
  });
});
