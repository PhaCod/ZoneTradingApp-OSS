import { isJsonObject } from '../../shared/types/json.ts';
import type { Timeframe } from '../../shared/types/market.ts';
import { parseTimeframeInput } from '../chart/timeframes.ts';
import { createLayout, createPane } from '../workspaces/model.ts';
import {
  CHART_LAYOUTS,
  getChartLayoutCount,
  type ChartLayout,
} from '../workspaces/layouts.ts';
import { decodeLegacyTemplate, parseStored, storedObject } from './decode.ts';
import { importIndicators } from './indicators.ts';
import { importDrawings } from './drawings.ts';
import type { ImportNotice, LegacyImport } from './types.ts';

interface ImportContext {
  symbol: string;
  timeframe: Timeframe;
}

export function importLegacyTemplate(
  value: unknown,
  context: ImportContext,
): LegacyImport | null {
  const template = decodeLegacyTemplate(value);
  if (!template) {
    return null;
  }
  const first = template.panels[0]!;
  const storage = isJsonObject(first.workspace) ? first.workspace : {};
  const saved = storedObject(storage['multi-chart-workspace']);
  const slots = Array.isArray(saved.slots)
    ? saved.slots.filter(isJsonObject).slice(0, 4)
    : [];
  const notices = new Set<ImportNotice>(['legacyGlobalColors']);
  const rawLayout = String(
    parseStored(storage['chart-layout']) ?? template.layoutType ?? '1',
  );
  const arrangement =
    rawLayout === 'SINGLE' || rawLayout === 'single'
      ? '1'
      : rawLayout === '2'
        ? '2-columns'
        : rawLayout;
  const supportedLayout = CHART_LAYOUTS.some((option) => option.id === arrangement);
  if (!supportedLayout) {
    notices.add('legacyUnsupportedLayout');
  }
  const layout = createLayout(template.name);
  layout.arrangement = supportedLayout ? (arrangement as ChartLayout) : '1';
  const drawingSets = new Map<string, ReturnType<typeof importDrawings>>();
  for (const [key, input] of Object.entries(storage)) {
    const match = /^oc_drawings_(.+)$/.exec(key) ?? /^oc_drawings:[^:]+:(.+)$/.exec(key);
    if (match) {
      const source = parseStored(input);
      const drawings = importDrawings(source);
      drawingSets.set(match[1]!, drawings);
      if (Array.isArray(source) && source.length !== drawings.length) {
        notices.add('legacyUnsupportedDrawings');
      }
    }
  }
  const drawingsBySymbol = Object.fromEntries(drawingSets);
  const singleSymbol = parseStored(storage['opencharts:selected-symbol']);
  const count = Math.max(
    getChartLayoutCount(layout.arrangement),
    slots.length,
    template.panels.length,
  );
  layout.panes = Array.from({ length: count }, (_, index) => {
    const slot = layout.arrangement === '1' && index === 0 ? {} : (slots[index] ?? {});
    const panel = template.panels[index] ?? first;
    const panelStorage = {
      ...storage,
      ...(isJsonObject(panel.workspace) ? panel.workspace : {}),
    };
    const prefs = isJsonObject(panel.prefs) ? panel.prefs : {};
    if (Array.isArray(panel.plugins) && panel.plugins.length) {
      notices.add('legacyUnsupportedPlugins');
    }
    const symbol =
      typeof slot.symbol === 'string' && slot.symbol
        ? slot.symbol
        : typeof singleSymbol === 'string' && singleSymbol
          ? singleSymbol
          : context.symbol;
    if (!slot.symbol && !singleSymbol) {
      notices.add('legacyFallbackContext');
    }
    const rawTimeframe = slot.timeframe ?? parseStored(panelStorage[`tf_${symbol}`]);
    const timeframe =
      typeof rawTimeframe === 'string' ? parseTimeframeInput(rawTimeframe) : null;
    if (!timeframe) {
      notices.add('legacyFallbackContext');
    }
    const pane = createPane(symbol);
    pane.timeframe = timeframe ?? context.timeframe;
    const view = slot.chartType ?? parseStored(panelStorage['chart-type']) ?? 'candles';
    if (view === 'candles' || view === 'line' || view === 'area' || view === 'bars') {
      pane.chartType = view;
    } else {
      notices.add('legacyUnsupportedView');
    }
    pane.showGrid = prefs.showGrid === true;
    pane.settings = {
      showBidLine: prefs.showBidLine !== false,
      showAskLine: prefs.showAskLine === true,
      extensions: {},
    };
    pane.indicators = importIndicators(
      slot.indicators ?? panel.indicators,
      panelStorage,
      symbol,
      pane.timeframe,
    );
    if (pane.indicators.some((instance) => instance.definitionId.startsWith('legacy.'))) {
      notices.add('legacyUnknownIndicators');
    }
    pane.drawings = drawingSets.get(symbol) ?? [];
    pane.drawingSets = drawingsBySymbol;
    pane.extensions = { legacySlot: slot, legacyPreferences: prefs };

    return pane;
  });
  const active =
    typeof saved.activeSlotId === 'string'
      ? slots.findIndex((slot) => slot.id === saved.activeSlotId)
      : 0;
  layout.activePaneId =
    layout.panes[
      Math.max(0, Math.min(getChartLayoutCount(layout.arrangement) - 1, active))
    ]!.id;
  layout.extensions = {
    legacyImport: { kind: 'template', source: template, notices: [...notices] },
  };

  return { name: template.name, layout, notices: [...notices] };
}
