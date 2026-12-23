import type { JsonObject } from '../../../shared/types/json.ts';
import type { IndicatorInstance } from '../../indicators/registry/types.ts';
import { getChartLayoutCount } from '../../workspaces/layouts.ts';
import { createPane, decodeLayout } from '../../workspaces/model.ts';
import type { ChartPaneDocument, LayoutDocument } from '../../workspaces/types.ts';
import type { TerminalSnapshot } from './storage.ts';
import type { TerminalContext } from './types.ts';
import { paneIndicatorOverride } from './paneIndicatorOverrides.ts';

const indicatorNames: Record<string, string> = {
  'builtin.sma': 'SMA',
  'builtin.ema': 'EMA',
  'builtin.rsi': 'RSI',
  'builtin.macd': 'MACD',
  'builtin.bollinger': 'BOLL',
  'builtin.atr': 'ATR',
  'builtin.stochastic': 'STOCH',
  'builtin.vwap': 'VWAP',
  'legacy.ICT': 'ICT',
  'legacy.ICT_HTF': 'ICT_HTF',
  'legacy.DYNAMIC_PROFILE': 'DYNAMIC_PROFILE',
  'legacy.SMC_FUSION': 'SMC_FUSION',
};

function read<T>(text: string | undefined, fallback: T): T {
  if (!text) {
    return fallback;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function archivedPanes(layout: LayoutDocument): ChartPaneDocument[] {
  const saved = layout.extensions?.terminal as JsonObject | undefined;
  const archive = saved?.paneArchive;
  if (!Array.isArray(archive) || !archive.length) {
    return [];
  }
  const restored = decodeLayout({
    ...layout,
    arrangement: '1',
    panes: archive,
    activePaneId: (archive[0] as JsonObject)?.id,
  });

  return restored?.panes ?? [];
}

function allPanes(layout: LayoutDocument): ChartPaneDocument[] {
  const panes = new Map(archivedPanes(layout).map((pane) => [pane.id, pane]));
  for (const pane of layout.panes) {
    panes.set(pane.id, pane);
  }

  return [...panes.values()].slice(-4);
}

export function terminalIndicatorNames(indicators: IndicatorInstance[]) {
  return indicators
    .filter((indicator) => indicator.enabled)
    .flatMap((indicator) => {
      const name = indicatorNames[indicator.definitionId];

      return name ? [name] : [];
    });
}

export function mergeTerminalIndicators(
  previous: IndicatorInstance[],
  names: readonly string[],
): IndicatorInstance[] {
  const reactivated = new Set<string>();
  const result = previous.map((indicator) => {
    const name = indicatorNames[indicator.definitionId];
    if (!name) {
      return indicator;
    }
    if (!names.includes(name)) {
      return { ...indicator, enabled: false };
    }
    // The old toolbar has one flag per definition. Preserve individual instance
    // visibility whenever at least one instance already represents that flag.
    if (
      previous.some(
        (item) => item.definitionId === indicator.definitionId && item.enabled,
      )
    ) {
      return indicator;
    }
    const enabled = !reactivated.has(indicator.definitionId);
    reactivated.add(indicator.definitionId);

    return { ...indicator, enabled };
  });
  for (const name of names) {
    const definitionId = Object.keys(indicatorNames).find(
      (key) => indicatorNames[key] === name,
    );
    if (
      !definitionId ||
      result.some((indicator) => indicator.definitionId === definitionId)
    ) {
      continue;
    }
    result.push({
      id: crypto.randomUUID(),
      definitionId,
      version: 1,
      enabled: true,
      inputs: {},
      style: {},
    });
  }

  return result;
}

/** Full terminal state remains versioned and extensible inside one layout. */
export function prepareTerminalSnapshot(
  layout: LayoutDocument,
  owner: string,
): TerminalSnapshot {
  const saved = layout.extensions?.terminal as JsonObject | undefined;
  const values: Record<string, string> = {};
  if (
    saved?.version === 1 &&
    saved.values &&
    typeof saved.values === 'object' &&
    !Array.isArray(saved.values)
  ) {
    for (const [key, value] of Object.entries(saved.values)) {
      if (typeof value === 'string') {
        values[key] = value;
      }
    }
  }
  const pane =
    layout.panes.find((item) => item.id === layout.activePaneId) ?? layout.panes[0]!;
  values['chart-layout'] = layout.arrangement;
  values['opencharts:selected-symbol'] = pane.symbol;
  values['chart-type'] = pane.chartType;
  values['opencharts:single-indicators'] = JSON.stringify(
    terminalIndicatorNames(pane.indicators),
  );
  for (const chart of layout.panes) {
    for (const [symbol, drawings] of Object.entries(chart.drawingSets ?? {})) {
      const drawingKey =
        owner === 'guest' ? `oc_drawings_${symbol}` : `oc_drawings:${owner}:${symbol}`;
      values[drawingKey] ??= JSON.stringify(drawings);
    }
    values[`tf_${chart.symbol}`] = chart.timeframe;
    const key =
      owner === 'guest'
        ? `oc_drawings_${chart.symbol}`
        : `oc_drawings:${owner}:${chart.symbol}`;
    values[key] ??= JSON.stringify(chart.drawings);
    if (chart.viewport) {
      values[`zonetrading:viewport:${chart.id}`] = JSON.stringify(chart.viewport);
    }
  }
  values['multi-chart-workspace'] = JSON.stringify({
    activeSlotId: pane.id,
    slots: [
      ...layout.panes,
      ...allPanes(layout).filter(
        (chart) => !layout.panes.some((visible) => visible.id === chart.id),
      ),
    ].map((chart) => ({
      id: chart.id,
      symbol: chart.symbol,
      timeframe: chart.timeframe,
      chartType: chart.chartType,
      replay: false,
      indicators: terminalIndicatorNames(chart.indicators),
    })),
  });
  const prefKey = owner === 'guest' ? 'trader_prefs' : `trader_prefs:${owner}`;
  const preferences = read<Record<string, string>>(values[prefKey], {});
  preferences.sharedChartType = pane.chartType;
  preferences.activeIndicators = values['opencharts:single-indicators']!;
  const contexts = read<Record<string, JsonObject>>(
    preferences.chartSymbolContextPreferences,
    {},
  );
  for (const chart of layout.panes) {
    contexts[JSON.stringify([chart.id])] = {
      ...contexts[JSON.stringify([chart.id])],
      showGrid: chart.showGrid,
      showBidLine: chart.settings.showBidLine,
      showAskLine: chart.settings.showAskLine,
    };
  }
  preferences.chartSymbolContextPreferences = JSON.stringify(contexts);
  values[prefKey] = JSON.stringify(preferences);

  return { version: 1, values };
}

export function projectTerminalLayout(
  layout: LayoutDocument,
  snapshot: TerminalSnapshot,
  owner: string,
  context?: TerminalContext,
): LayoutDocument {
  const { values } = snapshot;
  const preferences = read<Record<string, string>>(
    values[owner === 'guest' ? 'trader_prefs' : `trader_prefs:${owner}`],
    {},
  );
  const contexts = read<Record<string, JsonObject>>(
    preferences.chartSymbolContextPreferences,
    {},
  );
  const multi = read<{
    slots?: Array<{
      id: string;
      symbol: string;
      timeframe: ChartPaneDocument['timeframe'];
      chartType: ChartPaneDocument['chartType'];
      indicators: string[];
    }>;
    activeSlotId?: string;
  }>(values['multi-chart-workspace'], {});
  let panes = layout.panes;
  const arrangement = context?.arrangement ?? layout.arrangement;
  if (arrangement !== '1' && multi.slots?.length) {
    panes = multi.slots.slice(0, getChartLayoutCount(arrangement)).map((slot) => {
      const previous =
        layout.panes.find((item) => item.id === slot.id) ??
        archivedPanes(layout).find((item) => item.id === slot.id) ??
        createPane(slot.symbol);

      return {
        ...structuredClone(previous),
        id: slot.id,
        symbol: slot.symbol,
        timeframe: slot.timeframe,
        chartType: slot.chartType,
        indicators: mergeTerminalIndicators(
          previous.indicators,
          paneIndicatorOverride(slot.id, slot.symbol, slot.timeframe, values) ??
            slot.indicators,
        ),
      };
    });
  } else if (context) {
    panes = panes.map((pane) =>
      pane.id === layout.activePaneId
        ? {
            ...pane,
            symbol: context.symbol,
            timeframe: context.timeframe,
            chartType: context.chartType,
            indicators: mergeTerminalIndicators(
              pane.indicators,
              paneIndicatorOverride(pane.id, context.symbol, context.timeframe, values) ??
                context.indicators,
            ),
          }
        : pane,
    );
  }
  panes = panes.map((pane) => {
    const settings = contexts[JSON.stringify([pane.id])] ?? {};
    const drawingKey =
      owner === 'guest'
        ? `oc_drawings_${pane.symbol}`
        : `oc_drawings:${owner}:${pane.symbol}`;
    const drawings = read<ChartPaneDocument['drawings']>(
      values[drawingKey],
      pane.drawingSets?.[pane.symbol] ?? [],
    );

    return {
      ...pane,
      drawings,
      drawingSets: { ...pane.drawingSets, [pane.symbol]: drawings },
      viewport: read(values[`zonetrading:viewport:${pane.id}`], pane.viewport),
      showGrid:
        typeof settings.showGrid === 'boolean' ? settings.showGrid : pane.showGrid,
      settings: {
        ...pane.settings,
        showBidLine:
          typeof settings.showBidLine === 'boolean'
            ? settings.showBidLine
            : pane.settings.showBidLine,
        showAskLine:
          typeof settings.showAskLine === 'boolean'
            ? settings.showAskLine
            : pane.settings.showAskLine,
      },
    };
  });
  const activePaneId =
    arrangement !== '1' && panes.some((pane) => pane.id === multi.activeSlotId)
      ? multi.activeSlotId!
      : panes.some((pane) => pane.id === layout.activePaneId)
        ? layout.activePaneId
        : panes[0]!.id;

  if (arrangement === '1') {
    panes = [panes.find((pane) => pane.id === activePaneId) ?? panes[0]!];
  }

  return {
    ...layout,
    arrangement,
    activePaneId,
    panes,
    extensions: {
      ...layout.extensions,
      terminal: {
        version: 1,
        values,
        paneArchive: JSON.parse(
          JSON.stringify(
            [
              ...new Map(
                [...allPanes(layout), ...panes].map((pane) => [pane.id, pane]),
              ).values(),
            ].slice(-4),
          ),
        ),
      },
    },
  };
}
