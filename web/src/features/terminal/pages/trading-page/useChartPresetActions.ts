import { useCallback } from 'react';
import { getChartPreferencesFromStorage } from '../../hooks/useChartPreferences.ts';
import { createUuid } from '../../lib/createUuid.ts';
import type { IndicatorType } from '../../lib/indicators.ts';
import {
  createSymbolChartPreset,
  getSymbolChartPreset,
  setDefaultSymbolChartPreset,
} from '../../services/chartSymbolPresets.ts';
import { toast } from '../../services/toast.ts';
import type { ChartType } from '../trading/chartTypes.ts';
import type { Timeframe } from '../trading/constants.ts';

interface Options {
  activePresetId: string | undefined;
  selectedSymbol: string;
  timeframe: Timeframe;
  chartType: ChartType;
  activeIndicators: IndicatorType[];
  chartPreferenceProfileId: string;
  selectPreset: (presetId: string | undefined) => void;
  text: (label: string) => string;
}

export function useChartPresetActions({
  activePresetId,
  selectedSymbol,
  timeframe,
  chartType,
  activeIndicators,
  chartPreferenceProfileId,
  selectPreset,
  text,
}: Options) {
  const handleChartPresetChange = useCallback(
    (presetId: string | undefined) => {
      try {
        selectPreset(presetId);
      } catch (error) {
        toast.error(
          'Chart presets',
          error instanceof Error ? error.message : 'Could not switch chart presets.',
        );
      }
    },
    [selectPreset],
  );

  const handleSaveChartPreset = useCallback(
    (name: string) => {
      try {
        const existing = getSymbolChartPreset(activePresetId);
        const preset = createSymbolChartPreset({
          id: createUuid(),
          name,
          symbol: selectedSymbol,
          chartType,
          indicators: activeIndicators,
          preferences: getChartPreferencesFromStorage(chartPreferenceProfileId),
          ...(existing ? { indicatorSettings: existing.indicatorSettings } : {}),
        });
        selectPreset(preset.id);
        toast.success(text('Chart presets'), `${text('Saved')} "${name}"`);
      } catch (error) {
        toast.error(
          'Chart presets',
          error instanceof Error ? error.message : 'Could not save this chart preset.',
        );
      }
    },
    [
      activeIndicators,
      activePresetId,
      chartPreferenceProfileId,
      chartType,
      selectedSymbol,
      selectPreset,
      text,
    ],
  );

  const handleSetDefaultChartPreset = useCallback(
    (presetId: string | undefined) => {
      try {
        setDefaultSymbolChartPreset(selectedSymbol, timeframe, presetId);
      } catch (error) {
        toast.error(
          'Chart presets',
          error instanceof Error
            ? error.message
            : 'Could not set the default chart preset.',
        );
      }
    },
    [selectedSymbol, timeframe],
  );

  return { handleChartPresetChange, handleSaveChartPreset, handleSetDefaultChartPreset };
}
