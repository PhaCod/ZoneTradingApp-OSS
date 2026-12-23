import { afterEach, describe, expect, it } from 'vitest';
import {
  defaultChartStyle,
  parseChartStyle,
} from '../../src/features/chart-style/types.ts';
import {
  configureTerminalAppearance,
  globalWickColors,
} from '../../src/features/terminal/integration/appearance.ts';
import { DEFAULT_CHART_PREFS } from '../../src/features/terminal/hooks/useChartPreferences.ts';
import {
  CHART_COLORS,
  mergeChartColors,
  type ChartColorOverrides,
} from '../../src/features/terminal/pages/trading/constants.ts';
import {
  ICT_MODULES,
  ictModuleDefaultSettings,
  ictModuleSettings,
} from '../../src/features/terminal/lib/ict/modules.ts';
import { createIndicator } from '../../src/features/indicators/registry/index.ts';
import { createPane } from '../../src/features/workspaces/model.ts';

const noOverrides: ChartColorOverrides = {
  colorBackground: '',
  colorGrid: '',
  colorScaleText: '',
  colorCrosshair: '',
  colorBidLine: '',
  colorAskLine: '',
  colorPositionLong: '',
  colorPositionShort: '',
  colorOrderLine: '',
  colorTpLine: '',
  colorSlLine: '',
  candleUpColor: '',
  candleDownColor: '',
  candleUpBorderColor: '',
  candleDownBorderColor: '',
};
const module = (id: string) => ICT_MODULES.find((item) => item.id === id)!;

afterEach(() => configureTerminalAppearance(defaultChartStyle, () => {}));

describe('chart defaults follow the reference preset', () => {
  it('uses theme-following hollow candles with visible borders', () => {
    expect(defaultChartStyle).toMatchObject({
      upColor: '',
      downColor: '',
      wickUpColor: '',
      wickDownColor: '',
      borderUpColor: '',
      borderDownColor: '',
      borderVisible: true,
    });
    expect(parseChartStyle({})).toMatchObject({ upColor: '', borderVisible: true });
    // Saved account values are kept exactly.
    expect(parseChartStyle({ upColor: '#17b890', borderVisible: false })).toMatchObject({
      upColor: '#17b890',
      borderVisible: false,
    });

    const dark = mergeChartColors(CHART_COLORS.dark, noOverrides);
    expect(dark).toMatchObject({
      bodyUp: CHART_COLORS.dark.background,
      bodyDown: CHART_COLORS.dark.background,
      borderUp: '#17b890',
      borderDown: '#f0697c',
    });
    const light = mergeChartColors(CHART_COLORS.light, noOverrides);
    expect(light).toMatchObject({
      bodyUp: '#ffffff',
      borderUp: '#0f9d7a',
      borderDown: '#e0485e',
    });
    expect(
      mergeChartColors(CHART_COLORS.dark, { ...noOverrides, colorBackground: '#101010' })
        .bodyDown,
    ).toBe('#101010');
    const filled = mergeChartColors(CHART_COLORS.dark, {
      ...noOverrides,
      candleUpColor: '#123456',
    });
    expect(filled.bodyUp).toBe('#123456');
    expect(filled.up).toBe('#123456');

    configureTerminalAppearance(defaultChartStyle, () => {});
    expect(globalWickColors(light)).toEqual({ wickUp: '#0f9d7a', wickDown: '#e0485e' });
  });

  it('defaults to a clean chart with chart shift and quote lines hidden', () => {
    expect(DEFAULT_CHART_PREFS).toMatchObject({
      extendTimeScale: true,
      showGrid: false,
      showWatermark: false,
      showOhlcLegend: false,
      showSymbolTimeframe: false,
      showBidAskSpread: false,
      showBidLine: false,
      showAskLine: false,
      showCountdown: true,
      showCandleBorders: true,
      currentPriceLineStyle: 'dotted',
      currentPriceLabelFontSize: '11',
      currentPriceLabelWidth: '92',
      crosshairTimeLabelMarginBottom: '4',
    });
    expect(createPane().settings).toMatchObject({
      showBidLine: false,
      showAskLine: false,
    });
  });

  it('seeds compact ICT styles into new module instances only', () => {
    const previousDay = ictModuleDefaultSettings(module('ict.previous-day'));
    expect(previousDay.appearance.lines.pdh).toMatchObject({
      lineColor: '#3179f5',
      textColor: '#3179f5',
      fontSize: 6,
      offsetX: 11,
    });
    expect(previousDay.appearance.lines.pdl).toMatchObject({ offsetY: 2 });
    expect(previousDay.appearance.base).toMatchObject({
      lineScale: 0.65,
      textScale: 0.8,
    });
    expect(
      ictModuleDefaultSettings(module('ict.session-liquidity')).appearance.lines.nyLow,
    ).toMatchObject({ lineColor: '#3179f5', offsetY: 2 });
    expect(ictModuleDefaultSettings(module('ict.fvg')).appearance.lines).toEqual({
      fvgBull: expect.objectContaining({ fontSize: 6 }),
      fvgBear: expect.objectContaining({ fontSize: 6 }),
    });
    const midnight = ictModuleDefaultSettings(module('ict.midnight'));
    expect(midnight.inputs.midnightHistoryDays).toBe(2);
    expect(midnight.appearance.lines.midnight).toMatchObject({ offsetX: 11 });
    const background = ictModuleDefaultSettings(module('ict.session-background'));
    expect(background.inputs).toMatchObject({
      showAsiaBg: true,
      asiaBgColor: '#2962ff26',
      lonBgColor: '#2962ff26',
      nyBgColor: '#2962ff26',
    });

    // Instances saved without settings keep the original Pine fallbacks.
    const saved = ictModuleSettings(module('ict.midnight'), undefined);
    expect(saved.inputs.midnightHistoryDays).toBe(5);
    expect(saved.appearance.lines).toEqual({});
  });

  it('starts new Market Structure instances with compact solid labels', () => {
    expect(createIndicator('ict.market-structure').inputs).toMatchObject({
      structureMode: 'internal',
      mssConfirmation: 'close',
      mssLineStyle: 'solid',
      msbLineStyle: 'solid',
      textSize: 8,
    });
  });
});
