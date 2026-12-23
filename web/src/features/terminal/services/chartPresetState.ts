import {
  getChartPreferencesFromStorage,
  updateChartPreferences,
} from '../hooks/useChartPreferences.ts';
import { readTraderPrefs, writeTraderPrefs } from '../hooks/useTraderPreferences.ts';
import { terminalStorage } from '../integration/storage.ts';
import { INDICATOR_REGISTRY, type IndicatorType } from '../lib/indicators.ts';
import { normalizeChartType, type ChartType } from '../pages/trading/chartTypes.ts';
import {
  getActiveSymbolChartPresetId,
  getDefaultSymbolChartPresetId,
  getSymbolChartPreset,
} from './chartSymbolPresets.ts';
import { useAuthStore } from './store/store.tsx';

export type ChartPresetSetup = {
  presetId?: string;
  chartType: ChartType;
  indicators: IndicatorType[];
};

export function getSharedChartSetup(): ChartPresetSetup {
  const prefs = readTraderPrefs(useAuthStore.getState().user?.id);
  let indicators: unknown = getChartPreferencesFromStorage().activeIndicators;
  if (prefs.activeIndicators === undefined) {
    try {
      indicators = JSON.parse(
        terminalStorage.getItem('opencharts:single-indicators') ??
          JSON.stringify(indicators),
      );
    } catch {
      /* Keep the account baseline. */
    }
  }

  return {
    chartType: normalizeChartType(
      prefs.sharedChartType ?? terminalStorage.getItem('chart-type'),
    ),
    indicators: Array.isArray(indicators)
      ? indicators.filter((type): type is IndicatorType =>
          INDICATOR_REGISTRY.some((item) => item.type === type),
        )
      : [],
  };
}

/** A default wins when entering a symbol/TF, even after a temporary selection. */
export function getChartPresetOnContextEntry(
  symbol: string,
  timeframe: string,
): ChartPresetSetup {
  return getChartPresetSetup(
    symbol,
    getDefaultSymbolChartPresetId(symbol, timeframe) ??
      getActiveSymbolChartPresetId(symbol, timeframe),
  );
}

export function getChartPresetSetup(symbol: string, presetId?: string): ChartPresetSetup {
  const preset = getSymbolChartPreset(presetId);

  return preset?.symbol === symbol
    ? {
        presetId: preset.id,
        chartType: preset.chartType,
        indicators: [...preset.indicators],
      }
    : getSharedChartSetup();
}

export function updateSharedChartSetup(
  patch: Partial<Pick<ChartPresetSetup, 'chartType' | 'indicators'>>,
): void {
  if (patch.chartType !== undefined) {
    terminalStorage.setItem('chart-type', patch.chartType);
    const userId = useAuthStore.getState().user?.id;
    writeTraderPrefs(
      { ...readTraderPrefs(userId), sharedChartType: patch.chartType },
      userId,
    );
  }
  if (patch.indicators) {
    terminalStorage.setItem(
      'opencharts:single-indicators',
      JSON.stringify(patch.indicators),
    );
  }
  // Also sync chart-type-only edits to the account using the existing writer.
  updateChartPreferences(patch.indicators ? { activeIndicators: patch.indicators } : {});
}
