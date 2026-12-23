import { type ISeriesApi, type ISeriesPrimitive, type Time } from 'lightweight-charts';
import { BandsIndicator } from '../../../lib/chart-plugins/bands-indicator/bands-indicator.ts';
import { DeltaTooltipPrimitive } from '../../../lib/chart-plugins/delta-tooltip/delta-tooltip.ts';
import { CrosshairHighlightPrimitive } from '../../../lib/chart-plugins/highlight-bar-crosshair/highlight-bar-crosshair.ts';
import { SessionBreaks } from '../../../lib/chart-plugins/session-breaks/session-breaks.ts';
import { SessionHighlighting } from '../../../lib/chart-plugins/session-highlighting/session-highlighting.ts';
import { createForexSessionHighlighter } from '../../../lib/chart-plugins/session-highlighting/forex-sessions.ts';
import { TooltipPrimitive } from '../../../lib/chart-plugins/tooltip/tooltip.ts';
import { TF_INTERVAL_MS, type Timeframe } from '../constants.ts';
import { sessionBreakSchedule } from '../sessionBreakSchedule.ts';

// ── Chart plugin overlays ─────────────────────────────────────────────────────

interface PluginBuildCtx {
  isDark: boolean;
  timeframe: Timeframe;
  /** The chart's display-timezone formatter (same as the time-axis crosshair label). */
  timeFormatter?: (time: Time) => string;
  volumeSeries?: () => ISeriesApi<'Histogram'> | null;
  symbolCategory?: string;
  symbol?: string;
  exchangeTimeZone?: string;
  sessionOpen?: string | null;
  sessionBreakColor?: string;
  sessionBreakWidth?: string;
  sessionBreakStyle?: string;
}

// Session breaks are intraday-only: each daily+ candle already is a session.
function buildSessionBreaks(ctx: PluginBuildCtx): ISeriesPrimitive<Time> | null {
  const intervalMs = TF_INTERVAL_MS[ctx.timeframe] ?? 60_000;
  if (intervalMs >= 86_400_000) {
    return null;
  }

  return new SessionBreaks({
    color: ctx.sessionBreakColor || (ctx.isDark ? '#6b7280' : '#b2b5be'),
    width: Number(ctx.sessionBreakWidth) || 1,
    dash:
      ctx.sessionBreakStyle === 'solid'
        ? []
        : ctx.sessionBreakStyle === 'dotted'
          ? [1, 3]
          : ctx.sessionBreakStyle === 'dash-dot'
            ? [5, 3, 1, 3]
            : [5, 5],
    ...sessionBreakSchedule({
      symbol: ctx.symbol,
      category: ctx.symbolCategory,
      timeZone: ctx.exchangeTimeZone,
      openTime: ctx.sessionOpen,
    }),
  });
}

const PLUGIN_FACTORIES: Record<
  string,
  (ctx: PluginBuildCtx) => ISeriesPrimitive<Time> | null
> = {
  crosshair: ({ isDark }) =>
    new CrosshairHighlightPrimitive({
      color: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)',
    }),
  session: ({ isDark, timeframe }) => {
    // Daily+ bars span every session; a uniform tint would carry no information.
    const highlighter = createForexSessionHighlighter(
      TF_INTERVAL_MS[timeframe] ?? 60_000,
      isDark,
    );

    return highlighter ? new SessionHighlighting(highlighter) : null;
  },
  'session-breaks': buildSessionBreaks,
  bands: ({ isDark }) =>
    new BandsIndicator(
      isDark
        ? {}
        : { lineColor: 'rgba(41, 98, 255, 0.7)', fillColor: 'rgba(41, 98, 255, 0.05)' },
    ),
  tooltip: ({ isDark, timeFormatter, volumeSeries }) =>
    new TooltipPrimitive({
      lineColor: isDark ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.2)',
      formatTime: timeFormatter,
      volumeSeries,
      dark: isDark,
    }),
  'delta-tooltip': ({ isDark, timeFormatter }) =>
    new DeltaTooltipPrimitive({
      lineColor: isDark ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.2)',
      formatTime: timeFormatter,
    }),
};

function buildPlugin(id: string, ctx: PluginBuildCtx): ISeriesPrimitive<Time> | null {
  return PLUGIN_FACTORIES[id]?.(ctx) ?? null;
}

export function detachPlugins(
  series: ISeriesApi<'Candlestick'>,
  list: ISeriesPrimitive<Time>[],
): void {
  for (const p of list) {
    try {
      series.detachPrimitive(p);
    } catch {
      /* stale ref */
    }
  }
}

export function attachPlugins(
  series: ISeriesApi<'Candlestick'>,
  ids: string[],
  ctx: PluginBuildCtx,
  list: ISeriesPrimitive<Time>[],
): void {
  for (const id of ids) {
    const p = buildPlugin(id, ctx);
    if (p) {
      try {
        series.attachPrimitive(p);
        list.push(p);
      } catch {
        /* ignore */
      }
    }
  }
}
