import { terminalStorage } from '../../../integration/storage.ts';
import { INDICATOR_REGISTRY } from '../../../lib/indicators.ts';
import type { IndicatorType } from '../../../lib/indicators.ts';
import { getChartPresetOnContextEntry } from '../../../services/chartPresetState.ts';
import {
  getDefaultSymbolChartPresetId,
  getSymbolChartPreset,
} from '../../../services/chartSymbolPresets.ts';
import { paneIndicatorOverride } from '../../../integration/paneIndicatorOverrides.ts';
import { getChartLayout } from '../chartLayouts.ts';
import type { ChartLayout } from '../chartLayouts.ts';
import { normalizeChartType } from '../chartTypes.ts';
import { TIMEFRAMES } from '../constants.ts';
import type { Timeframe } from '../constants.ts';
import type { ChartSlot, LayoutTracks } from './types.ts';

export function readSavedLayoutTracks(): Partial<Record<ChartLayout, LayoutTracks>> {
  try {
    const saved = terminalStorage.getItem('multi-chart-layout-tracks');
    if (!saved) {
      return {};
    }
    const parsed = JSON.parse(saved) as Record<string, Partial<LayoutTracks>>;
    const tracks: Partial<Record<ChartLayout, LayoutTracks>> = {};
    for (const layout of [
      '2-columns',
      '2-rows',
      '3-columns',
      '3-rows',
      '3-left',
      '3-right',
      '3-top',
      '3-bottom',
      '4',
    ] as const) {
      const config = getChartLayout(layout);
      const columns = parsed[layout]?.columns;
      const rows = parsed[layout]?.rows;
      const mobileRows = parsed[layout]?.mobileRows;
      const columnCount = config.columns.split(' ').length;
      const rowCount = config.rows.split(' ').length;
      if (
        Array.isArray(columns) &&
        columns.length === columnCount &&
        columns.every((value) => Number.isFinite(value) && value > 0) &&
        Array.isArray(rows) &&
        rows.length === rowCount &&
        rows.every((value) => Number.isFinite(value) && value > 0)
      ) {
        tracks[layout] = {
          columns,
          rows,
          ...(Array.isArray(mobileRows) &&
          mobileRows.length === 2 &&
          mobileRows.every((value) => Number.isFinite(value) && value > 0)
            ? { mobileRows }
            : {}),
        };
      }
    }

    return tracks;
  } catch {
    return {};
  }
}

export function defaultLayoutTracks(layout: ChartLayout): LayoutTracks {
  const config = getChartLayout(layout);

  return {
    columns: config.columns.split(' ').map(() => 1),
    rows: config.rows.split(' ').map(() => 1),
  };
}

export function parseLayoutAreas(areas: string): string[][] {
  return [...areas.matchAll(/"([^"]+)"/g)].map(([, row]) => row!.split(/\s+/));
}

export function createDefaultSlots(symbol: string, timeframe: Timeframe): ChartSlot[] {
  const comparisonTimeframes: Timeframe[] = [timeframe, '5m', '1h', '4h'];

  return Array.from({ length: 4 }, (_, index) => ({
    id: `chart-${index + 1}`,
    symbol,
    timeframe: comparisonTimeframes[index] ?? timeframe,
    replay: false,
    ...getChartPresetOnContextEntry(symbol, comparisonTimeframes[index] ?? timeframe),
  }));
}

export function readSavedWorkspace(
  symbol: string,
  timeframe: Timeframe,
  initialIndicators: IndicatorType[],
): ChartSlot[] {
  const fallback = createDefaultSlots(symbol, timeframe);
  try {
    const saved = terminalStorage.getItem('multi-chart-workspace');
    if (!saved) {
      return fallback;
    }
    const parsed = JSON.parse(saved) as { slots?: ChartSlot[] };
    if (
      !Array.isArray(parsed.slots) ||
      parsed.slots.length < 1 ||
      parsed.slots.length > 4
    ) {
      return fallback;
    }
    const slots = parsed.slots.filter(
      (slot): slot is ChartSlot =>
        typeof slot?.id === 'string' &&
        typeof slot.symbol === 'string' &&
        TIMEFRAMES.includes(slot.timeframe) &&
        typeof slot.replay === 'boolean',
    );
    if (slots.length !== parsed.slots.length) {
      return fallback;
    }

    return [...slots, ...fallback.slice(slots.length)].map((slot, index) => {
      const savedIndicators = (
        (parsed.slots![index] ?? slot) as ChartSlot & { indicators?: unknown }
      ).indicators;
      const savedPresetId = typeof slot.presetId === 'string' ? slot.presetId : undefined;
      const savedPreset = getSymbolChartPreset(savedPresetId);
      const preset =
        getSymbolChartPreset(
          getDefaultSymbolChartPresetId(slot.symbol, slot.timeframe),
        ) ?? (savedPreset?.symbol === slot.symbol ? savedPreset : undefined);
      const activePreset = preset?.symbol === slot.symbol ? preset : undefined;

      return {
        ...slot,
        ...(activePreset ? { presetId: activePreset.id } : { presetId: undefined }),
        chartType: activePreset?.chartType ?? normalizeChartType(slot.chartType),
        previousChartType: slot.previousChartType === 'line' ? 'line' : 'candles',
        indicators:
          paneIndicatorOverride(slot.id, slot.symbol, slot.timeframe) ??
          (activePreset
            ? activePreset.indicators.filter((indicator) =>
                INDICATOR_REGISTRY.some((item) => item.type === indicator),
              )
            : Array.isArray(savedIndicators)
              ? savedIndicators.filter(
                  (indicator): indicator is IndicatorType =>
                    typeof indicator === 'string' &&
                    INDICATOR_REGISTRY.some((item) => item.type === indicator),
                )
              : [...initialIndicators]),
      };
    });
  } catch {
    return fallback;
  }
}
