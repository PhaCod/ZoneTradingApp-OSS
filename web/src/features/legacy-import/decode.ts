import { isJsonObject, type JsonObject } from '../../shared/types/json.ts';
import type { LegacyAnalysisMeta, LegacyTemplate } from './types.ts';

export function decodeLegacyTemplate(value: unknown): LegacyTemplate | null {
  if (
    !isJsonObject(value) ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    !Array.isArray(value.panels) ||
    !value.panels.length ||
    value.panels.length > 4
  ) {
    return null;
  }
  const panels = value.panels.filter(isJsonObject);
  if (
    panels.length !== value.panels.length ||
    panels.some(
      (panel) =>
        (panel.version !== 1 && panel.version !== 2) ||
        !isJsonObject(panel.prefs) ||
        !Array.isArray(panel.indicators),
    )
  ) {
    return null;
  }

  return { ...value, name: value.name.trim().slice(0, 100), panels };
}

export function decodeAnalysisMeta(value: unknown): LegacyAnalysisMeta | null {
  if (
    !isJsonObject(value) ||
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.symbol !== 'string' ||
    typeof value.timeframe !== 'string' ||
    !value.id ||
    !value.symbol ||
    !value.name.trim()
  ) {
    return null;
  }

  return {
    id: value.id,
    name: value.name,
    symbol: value.symbol,
    timeframe: value.timeframe,
    drawingCount: typeof value.drawingCount === 'number' ? value.drawingCount : 0,
  };
}

export function parseStored(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export function storedObject(value: unknown): JsonObject {
  const parsed = parseStored(value);

  return isJsonObject(parsed) ? parsed : {};
}
