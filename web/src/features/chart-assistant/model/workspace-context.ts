import type { LayoutDocument, ChartPaneDocument } from '../../workspaces/types.ts';
import type { ChartAnalysisHost } from '../../terminal/pages/trading/chart-analysis-context/helpers.ts';

const MAX_CANDLES = 180;
const MAX_CONTEXT = 175_000;

export function workspaceScope(layout: LayoutDocument | undefined) {
  return JSON.stringify(
    layout && [
      layout.id,
      layout.arrangement,
      layout.activePaneId,
      layout.panes.map(({ id, symbol, timeframe, chartType }) => [
        id,
        symbol,
        timeframe,
        chartType,
      ]),
    ],
  );
}

function drawingSummary(host: ChartAnalysisHost | undefined) {
  return (host?.drawings ?? []).slice(-40).map((drawing) => ({
    id: drawing.id,
    type: drawing.type,
    price: drawing.price,
    price2: drawing.price2,
    time: drawing.time,
    time2: drawing.time2,
    text: drawing.text?.slice(0, 300),
    color: drawing.color,
    locked: drawing.locked,
  }));
}

function capturePane(pane: ChartPaneDocument, host: ChartAnalysisHost | undefined) {
  const matches =
    host?.symbol === pane.symbol &&
    host.timeframe === pane.timeframe &&
    (!host.paneId || host.paneId === pane.id);
  const chart = matches ? host.tools?.capture() : undefined;
  const candles = (chart?.candles ?? []).slice(-MAX_CANDLES);

  return {
    paneId: pane.id,
    symbol: pane.symbol,
    timeframe: pane.timeframe,
    chartType: pane.chartType,
    status: candles.length ? 'ready' : 'unavailable',
    candles,
    replay: chart?.replay ?? false,
    priceBasis: 'broker',
    displayPriceOffset: chart?.priceOffset ?? 0,
    visibleRange: chart?.visibleRange,
    settings: {
      showGrid: pane.showGrid,
      showBidLine: pane.settings.showBidLine,
      showAskLine: pane.settings.showAskLine,
    },
    indicatorCount: pane.indicators.length,
    indicators: pane.indicators.slice(0, 32).map((item) => ({
      id: item.id,
      definitionId: item.definitionId,
      enabled: item.enabled,
      inputs:
        JSON.stringify(item.inputs).length <= 4_000 ? item.inputs : { omitted: true },
    })),
    drawingCount: matches ? host.drawings.length : 0,
    drawings: drawingSummary(matches ? host : undefined),
  };
}

/** Capture on demand only. Tick updates never trigger model calls or copying history. */
export function captureWorkspace(
  layout: LayoutDocument | undefined,
  hosts: ReadonlyMap<string, ChartAnalysisHost>,
  activeHost: ChartAnalysisHost | null | undefined,
  budget = MAX_CONTEXT,
) {
  const panes = (layout?.panes ?? [])
    .slice(0, 4)
    .map((pane) => capturePane(pane, hosts.get(pane.id)));
  const active = panes.find((pane) => pane.paneId === layout?.activePaneId);
  const fallback = !active ? activeHost?.tools?.capture() : undefined;
  const result = {
    targetPaneId: layout?.activePaneId,
    symbol: active?.symbol ?? activeHost?.symbol,
    timeframe: active?.timeframe ?? activeHost?.timeframe,
    candles: active?.candles ?? fallback?.candles.slice(-MAX_CANDLES) ?? [],
    replay: active?.replay ?? fallback?.replay ?? false,
    priceBasis: 'broker',
    displayPriceOffset: active?.displayPriceOffset ?? fallback?.priceOffset ?? 0,
    visibleRange: active?.visibleRange ?? fallback?.visibleRange,
    drawings: active?.drawings ?? drawingSummary(activeHost ?? undefined),
    indicators: active?.indicators ?? [],
    workspace: {
      layoutId: layout?.id,
      name: layout?.name.slice(0, 200),
      arrangement: layout?.arrangement,
      activePaneId: layout?.activePaneId,
      panes,
      maxCandlesPerPane: MAX_CANDLES,
      bounded: true,
    },
  };
  // Keep multi-pane requests below Core's context limit even with many saved inputs/drawings.
  // Omitted fields are explicit; never silently fabricate an empty market snapshot.
  const limit = Math.min(budget, MAX_CONTEXT);
  if (JSON.stringify(result).length > limit) {
    panes.forEach((pane) => {
      pane.indicators.forEach((indicator) => {
        indicator.inputs = { omitted: true };
      });
      pane.drawings.splice(20);
    });
  }
  while (
    JSON.stringify(result).length > limit &&
    panes.some((pane) => pane.candles.length > 20)
  ) {
    panes.forEach((pane) => {
      pane.candles.splice(0, Math.max(0, Math.floor(pane.candles.length / 2) - 1));
    });
  }
  if (JSON.stringify(result).length > limit) {
    panes.forEach((pane) => {
      pane.indicators.splice(8);
      pane.drawings.splice(4);
      pane.candles.splice(0, Math.max(0, pane.candles.length - 20));
    });
  }

  return result;
}
