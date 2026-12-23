import { TIMEFRAMES, type Timeframe } from '../../shared/types/market.ts';
import { isJsonObject } from '../../shared/types/json.ts';
import { migrateIndicator } from '../indicators/registry/index.ts';
import type { DrawingLine } from '../chart/drawing-engine/contracts.ts';
import { CHART_LAYOUTS, getChartLayoutCount, type ChartLayout } from './layouts.ts';
import type {
  ChartPaneDocument,
  LayoutDocument,
  WorkspaceCollection,
  WorkspaceRecord,
} from './types.ts';

let defaultPaneSymbol = 'XAUUSD';

/** Guests without MT5 data open free exchange charts (Core's access payload). */
export function setDefaultPaneSymbol(symbol: string) {
  defaultPaneSymbol = symbol;
}

/**
 * Pane extension holding the symbol a pane received by default. While the pane
 * still shows it, the default may be replaced (e.g. XAUUSD -> free XAUUSDT).
 */
export const AUTO_SYMBOL_EXTENSION = 'zonetrading.autoSymbol';

export function createPane(symbol?: string): ChartPaneDocument {
  return {
    id: crypto.randomUUID(),
    symbol: symbol ?? defaultPaneSymbol,
    timeframe: '15m',
    chartType: 'candles',
    showGrid: false,
    settings: { showBidLine: false, showAskLine: false, extensions: {} },
    indicators: [],
    drawings: [],
    drawingSets: {},
    viewport: null,
    extensions:
      symbol === undefined ? { [AUTO_SYMBOL_EXTENSION]: defaultPaneSymbol } : {},
  };
}

export function createLayout(name = 'Unnamed Layout'): LayoutDocument {
  const pane = createPane();

  return {
    id: crypto.randomUUID(),
    version: 1,
    name,
    arrangement: '1',
    activePaneId: pane.id,
    panes: [pane],
    extensions: {},
  };
}

export function createWorkspace(name = 'Unnamed Workspace'): WorkspaceRecord {
  return {
    id: crypto.randomUUID(),
    revision: 0,
    updatedAt: new Date().toISOString(),
    dirty: true,
    document: { version: 2, name, layout: createLayout(name) },
  };
}

export function changeLayout(
  layout: LayoutDocument,
  arrangement: ChartLayout,
): LayoutDocument {
  const panes = [...layout.panes];
  while (panes.length < getChartLayoutCount(arrangement)) {
    panes.push(createPane(panes[0]?.symbol));
  }
  const visible = panes.slice(0, getChartLayoutCount(arrangement));

  return {
    ...layout,
    arrangement,
    panes,
    activePaneId: visible.some((pane) => pane.id === layout.activePaneId)
      ? layout.activePaneId
      : visible[0]!.id,
  };
}

export function changePaneSymbol(
  pane: ChartPaneDocument,
  symbol: string,
): ChartPaneDocument {
  const drawingSets = { ...pane.drawingSets, [pane.symbol]: pane.drawings };

  return {
    ...pane,
    symbol,
    drawings: drawingSets[symbol] ?? [],
    drawingSets,
    viewport: null,
  };
}

function drawingList(value: unknown): DrawingLine[] {
  return Array.isArray(value)
    ? value.filter(
        (drawing): drawing is DrawingLine =>
          !!drawing &&
          typeof drawing === 'object' &&
          typeof drawing.id === 'string' &&
          typeof drawing.type === 'string' &&
          typeof drawing.color === 'string' &&
          Number.isFinite(drawing.price),
      )
    : [];
}

function decodePane(value: unknown): ChartPaneDocument | null {
  if (
    !isJsonObject(value) ||
    typeof value.id !== 'string' ||
    typeof value.symbol !== 'string' ||
    !TIMEFRAMES.includes(value.timeframe as Timeframe)
  ) {
    return null;
  }
  const type = value.chartType;
  if (
    type !== 'candles' &&
    type !== 'heikin-ashi' &&
    type !== 'line' &&
    type !== 'area' &&
    type !== 'bars' &&
    type !== 'bubble' &&
    type !== 'footprint'
  ) {
    return null;
  }
  const viewport =
    isJsonObject(value.viewport) &&
    typeof value.viewport.from === 'number' &&
    typeof value.viewport.to === 'number' &&
    Number.isFinite(value.viewport.from) &&
    Number.isFinite(value.viewport.to) &&
    value.viewport.from < value.viewport.to
      ? { from: value.viewport.from, to: value.viewport.to }
      : null;
  const settings = isJsonObject(value.settings) ? value.settings : {};
  const drawingSets = isJsonObject(value.drawingSets)
    ? Object.fromEntries(
        Object.entries(value.drawingSets).map(([symbol, drawings]) => [
          symbol,
          drawingList(drawings),
        ]),
      )
    : {};

  return {
    ...value,
    id: value.id,
    symbol: value.symbol,
    timeframe: value.timeframe as Timeframe,
    chartType: type,
    showGrid: value.showGrid === true,
    settings: {
      ...settings,
      showBidLine: settings.showBidLine !== false,
      showAskLine: settings.showAskLine === true,
      extensions: isJsonObject(settings.extensions) ? settings.extensions : {},
    },
    indicators: Array.isArray(value.indicators)
      ? value.indicators.map(migrateIndicator).filter((instance) => instance !== null)
      : [],
    drawings: drawingList(value.drawings),
    drawingSets,
    viewport,
    extensions: isJsonObject(value.extensions) ? value.extensions : {},
  };
}

export function decodeLayout(value: unknown): LayoutDocument | null {
  if (
    !isJsonObject(value) ||
    value.version !== 1 ||
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    !Array.isArray(value.panes) ||
    value.panes.length < 1 ||
    value.panes.length > 4
  ) {
    return null;
  }
  const arrangement = CHART_LAYOUTS.find((item) => item.id === value.arrangement)?.id;
  const panes = value.panes.map(decodePane);
  if (
    !arrangement ||
    panes.some((pane) => pane === null) ||
    panes.length < getChartLayoutCount(arrangement)
  ) {
    return null;
  }
  const charts = panes.filter((pane) => pane !== null);
  if (new Set(charts.map((pane) => pane.id)).size !== charts.length) {
    return null;
  }

  return {
    ...value,
    id: value.id,
    version: 1,
    name: value.name.slice(0, 100),
    arrangement,
    activePaneId: charts
      .slice(0, getChartLayoutCount(arrangement))
      .some((pane) => pane.id === value.activePaneId)
      ? String(value.activePaneId)
      : charts[0]!.id,
    panes: charts,
    extensions: isJsonObject(value.extensions) ? value.extensions : {},
  };
}

/** Read v1 drafts without replacing the user's saved layout or unknown indicator inputs. */
export function decodeWorkspace(value: unknown): WorkspaceRecord | null {
  if (
    !isJsonObject(value) ||
    typeof value.id !== 'string' ||
    typeof value.revision !== 'number' ||
    !Number.isInteger(value.revision) ||
    value.revision < 0 ||
    !isJsonObject(value.document)
  ) {
    return null;
  }
  const document = value.document;
  const name =
    typeof document.name === 'string' ? document.name.trim().slice(0, 100) : '';
  const layout =
    document.version === 1
      ? decodeLayout({
          version: 1,
          id: `layout-${value.id}`,
          name,
          arrangement: document.layout,
          panes: document.panes,
          activePaneId: document.activePaneId,
        })
      : decodeLayout(document.layout);
  if (!layout || !name) {
    return null;
  }

  return {
    id: value.id,
    revision: value.revision,
    updatedAt:
      typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString(),
    document: { version: 2, name, layout },
    dirty: value.dirty === true,
    provisional: value.provisional === true,
  };
}

export function parseCollection(value: unknown): WorkspaceCollection {
  if (isJsonObject(value) && Array.isArray(value.items)) {
    const items = value.items.map(decodeWorkspace).filter((item) => item !== null);
    if (items.length) {
      const activeId = items.some((item) => item.id === value.activeId)
        ? String(value.activeId)
        : items[0]!.id;
      const openIds = Array.isArray(value.openIds)
        ? value.openIds.filter(
            (id): id is string =>
              typeof id === 'string' && items.some((item) => item.id === id),
          )
        : [activeId];

      return { items, activeId, openIds: [...new Set([...openIds, activeId])] };
    }
  }
  const first = createWorkspace();
  first.provisional = true;
  first.dirty = false;

  return { activeId: first.id, openIds: [first.id], items: [first] };
}
