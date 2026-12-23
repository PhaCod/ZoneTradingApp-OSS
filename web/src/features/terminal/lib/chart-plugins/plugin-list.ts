/** Chart plugin ids are persisted in ChartPreferences.activePlugins; never rename them. */
export const CHART_PLUGIN_ITEMS = [
  { id: 'crosshair', label: 'Crosshair Highlight' },
  { id: 'session', label: 'Session Highlighting' },
  { id: 'session-breaks', label: 'Session Breaks' },
  { id: 'bands', label: 'Bollinger Bands (20, 2)' },
  { id: 'tooltip', label: 'OHLCV Tooltip' },
  { id: 'delta-tooltip', label: 'Price delta tooltip' },
] as const satisfies ReadonlyArray<{ id: string; label: string }>;

export type ChartPluginId = (typeof CHART_PLUGIN_ITEMS)[number]['id'];

const KNOWN_PLUGIN_IDS = new Set<string>(CHART_PLUGIN_ITEMS.map((item) => item.id));

export function isKnownChartPlugin(id: string): id is ChartPluginId {
  return KNOWN_PLUGIN_IDS.has(id);
}

export function countKnownChartPlugins(ids: readonly string[]): number {
  return new Set(ids.filter(isKnownChartPlugin)).size;
}

/**
 * Toggle one id without disturbing order or unknown (future/legacy) ids, so a
 * newer client's saved list survives a round trip through this one.
 */
export function toggleChartPluginId(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];
}

/** Stable comparison key so an equal list never re-attaches chart primitives. */
export function chartPluginListKey(ids: readonly string[]): string {
  return ids.join('\u001f');
}

export function chartPluginListFromKey(key: string): string[] {
  return key ? key.split('\u001f') : [];
}
