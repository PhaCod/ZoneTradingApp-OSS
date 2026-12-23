import { describe, expect, it } from 'vitest';
import {
  bollingerAt,
  computeBollingerBands,
} from '../../../src/features/terminal/lib/chart-plugins/bands-indicator/bollinger.ts';
import {
  pluginCrosshairOverride,
  resolveCrosshairVisibility,
} from '../../../src/features/terminal/lib/chart-plugins/crosshair-overrides.ts';
import {
  chartPluginListFromKey,
  chartPluginListKey,
  countKnownChartPlugins,
  toggleChartPluginId,
} from '../../../src/features/terminal/lib/chart-plugins/plugin-list.ts';
import {
  createForexSessionHighlighter,
  forexSessionColor,
  forexSessionsAt,
} from '../../../src/features/terminal/lib/chart-plugins/session-highlighting/forex-sessions.ts';
import {
  formatCompactVolume,
  formatSignedDelta,
  ohlcvTooltipContent,
} from '../../../src/features/terminal/lib/chart-plugins/tooltip/ohlcv-content.ts';

const utc = (iso: string) => Date.parse(iso);

describe('forex session windows', () => {
  it('follows London and New York daylight saving time', () => {
    // Winter (GMT / EST): London 08:00-17:00 UTC, New York 13:00-22:00 UTC.
    expect(forexSessionsAt(utc('2026-01-14T07:30:00Z'))).not.toContain('london');
    expect(forexSessionsAt(utc('2026-01-14T08:00:00Z'))).toContain('london');
    expect(forexSessionsAt(utc('2026-01-14T12:59:00Z'))).not.toContain('newYork');
    expect(forexSessionsAt(utc('2026-01-14T13:00:00Z'))).toContain('newYork');
    // Summer (BST / EDT): both open an hour earlier in UTC.
    expect(forexSessionsAt(utc('2026-07-15T07:00:00Z'))).toContain('london');
    expect(forexSessionsAt(utc('2026-07-15T12:00:00Z'))).toContain('newYork');
    expect(forexSessionsAt(utc('2026-07-15T16:00:00Z'))).not.toContain('london');
  });

  it('handles the US/UK DST gap weeks independently', () => {
    // 2026-03-10: New York is already on EDT while London is still on GMT.
    expect(forexSessionsAt(utc('2026-01-14T12:00:00Z'))).toEqual(['london']);
    expect(forexSessionsAt(utc('2026-03-10T12:00:00Z'))).toEqual(['london', 'newYork']);
    expect(forexSessionsAt(utc('2026-03-10T07:00:00Z'))).toEqual(['asia']);
    expect(forexSessionsAt(utc('2026-03-10T08:00:00Z'))).toEqual(['asia', 'london']);
  });

  it('keeps Tokyo fixed and closes on local weekends', () => {
    expect(forexSessionsAt(utc('2026-01-14T00:00:00Z'))).toEqual(['asia']);
    expect(forexSessionsAt(utc('2026-01-14T09:00:00Z'))).not.toContain('asia');
    expect(forexSessionsAt(utc('2026-01-17T12:00:00Z'))).toEqual([]); // Saturday
  });

  it('colours overlaps distinctly with visible alpha', () => {
    const overlap = forexSessionColor(forexSessionsAt(utc('2026-01-14T14:00:00Z')), true);
    const london = forexSessionColor(['london'], true);
    expect(forexSessionsAt(utc('2026-01-14T14:00:00Z'))).toEqual(['london', 'newYork']);
    expect(overlap).not.toBe(london);
    const alpha = Number(/,\s*([\d.]+)\)$/.exec(london)?.[1]);
    expect(alpha).toBeGreaterThanOrEqual(0.06);
    expect(forexSessionColor([], false)).toBe('transparent');
  });

  it('is disabled on daily and higher timeframes', () => {
    expect(createForexSessionHighlighter(86_400_000, true)).toBeNull();
    const highlighter = createForexSessionHighlighter(3_600_000, true);
    expect(highlighter?.(utc('2026-01-14T14:00:00Z') / 1000)).toMatch(/^rgba/);
  });
});

describe('bollinger bands', () => {
  it('uses SMA ± k population standard deviations', () => {
    const closes = [2, 4, 4, 4, 5, 5, 7, 9];
    const point = bollingerAt(closes, 7, 8, 2)!;
    expect(point.middle).toBe(5);
    expect(point.upper).toBe(9);
    expect(point.lower).toBe(1);
    const bands = computeBollingerBands(closes, 8, 2);
    expect(bands.slice(0, 7).every((item) => item === null)).toBe(true);
    expect(bands[7]).toEqual(point);
  });

  it('stays exact for large index prices', () => {
    const closes = Array.from({ length: 40 }, (_, index) => 21_000 + (index % 2));
    const point = bollingerAt(closes, 39, 20, 2)!;
    expect(point.middle).toBeCloseTo(21_000.5, 9);
    expect(point.upper - point.middle).toBeCloseTo(1, 9);
  });
});

describe('tooltip formatting', () => {
  const format5 = (price: number) => price.toFixed(5);

  it('formats every OHLC value with the symbol precision', () => {
    expect(
      ohlcvTooltipContent(
        { open: 1.0871, high: 1.08755, low: 1.087, close: 1.08712, volume: 1530 },
        format5,
      ),
    ).toEqual({
      price: '1.08712',
      details: 'O 1.08710  H 1.08755  L 1.08700  V 1.53K',
    });
    expect(ohlcvTooltipContent({ value: 1.2 }, format5)).toEqual({
      price: '1.20000',
      details: '',
    });
  });

  it('formats compact volume and signed deltas', () => {
    expect(formatCompactVolume(950)).toBe('950');
    expect(formatCompactVolume(2_500_000)).toBe('2.5M');
    expect(formatSignedDelta(0.00042, 1.08, format5)).toEqual({
      delta: '+0.00042',
      percent: '+0.04%',
    });
    expect(formatSignedDelta(-12.5, 21_000, (value) => value.toFixed(1))).toEqual({
      delta: '−12.5',
      percent: '−0.06%',
    });
  });
});

describe('plugin list and crosshair ownership', () => {
  it('toggles ids without dropping unknown persisted ids', () => {
    expect(toggleChartPluginId(['future', 'bands'], 'bands')).toEqual(['future']);
    expect(toggleChartPluginId(['future'], 'tooltip')).toEqual(['future', 'tooltip']);
    expect(countKnownChartPlugins(['future', 'tooltip', 'tooltip'])).toBe(1);
    expect(chartPluginListFromKey(chartPluginListKey(['a', 'b']))).toEqual(['a', 'b']);
    expect(chartPluginListFromKey(chartPluginListKey([]))).toEqual([]);
  });

  it('restores preference visibility when crosshair plugins turn off', () => {
    const prefs = { showVertical: true, showHorizontal: true };
    expect(resolveCrosshairVisibility(prefs, ['crosshair'])).toEqual({
      vertVisible: false,
      horzVisible: true,
    });
    expect(resolveCrosshairVisibility(prefs, ['delta-tooltip'])).toEqual({
      vertVisible: false,
      horzVisible: false,
    });
    expect(resolveCrosshairVisibility(prefs, [])).toEqual({
      vertVisible: true,
      horzVisible: true,
    });
    expect(
      resolveCrosshairVisibility({ showVertical: false, showHorizontal: true }, []),
    ).toEqual({ vertVisible: false, horzVisible: true });
    expect(pluginCrosshairOverride(['session', 'bands'])).toEqual({
      hideVertLine: false,
      hideHorzLine: false,
    });
  });
});
