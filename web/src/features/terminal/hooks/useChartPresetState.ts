import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react';
import type { IndicatorType } from '../lib/indicators.ts';
import type { ChartType } from '../pages/trading/chartTypes.ts';
import {
  getChartPresetOnContextEntry,
  getChartPresetSetup,
  updateSharedChartSetup,
  type ChartPresetSetup,
} from '../services/chartPresetState.ts';
import {
  setActiveSymbolChartPreset,
  symbolChartPresetEventName,
  updateSymbolChartPreset,
} from '../services/chartSymbolPresets.ts';
import { useAuthStore } from '../services/store/store.tsx';
import { terminalReloadEvent } from '../integration/storage.ts';
import { terminalIndicatorNames } from '../integration/layout.ts';
import type { LayoutDocument } from '../../workspaces/types.ts';
import {
  paneIndicatorOverride,
  setPaneIndicatorOverride,
} from '../integration/paneIndicatorOverrides.ts';

export function useChartPresetState(symbol: string, timeframe: string, paneId?: string) {
  const userId = useAuthStore((state) => state.user?.id);
  const scope = JSON.stringify([userId, paneId, symbol, timeframe]);
  const setup = (presetId?: string, entering = false) => {
    const result = entering
      ? getChartPresetOnContextEntry(symbol, timeframe)
      : getChartPresetSetup(symbol, presetId);

    return {
      ...result,
      indicators: paneIndicatorOverride(paneId, symbol, timeframe) ?? result.indicators,
    };
  };
  const [stored, setStored] = useState(() => ({
    scope,
    ...setup(undefined, true),
  }));
  let current = stored;
  if (stored.scope !== scope) {
    current = { scope, ...setup(undefined, true) };
    setStored(current);
  }
  const latest = useRef(current);
  latest.current = current;
  useEffect(() => {
    const reload = (event: Event) => {
      const layout = (event as CustomEvent<LayoutDocument>).detail;
      const pane = layout.panes.find((item) => item.id === paneId);
      if (!pane) {
        return;
      }
      const next = {
        scope: JSON.stringify([userId, paneId, pane.symbol, pane.timeframe]),
        presetId: undefined,
        chartType: pane.chartType,
        indicators: terminalIndicatorNames(pane.indicators) as IndicatorType[],
      };
      latest.current = next;
      setStored(next);
    };
    window.addEventListener(terminalReloadEvent, reload);

    return () => window.removeEventListener(terminalReloadEvent, reload);
  }, [paneId, userId]);
  useEffect(() => {
    const refresh = () => {
      const before = latest.current;
      if (before.scope !== scope) {
        return;
      }
      const baseline = getChartPresetSetup(symbol, before.presetId);
      const next = {
        scope,
        ...baseline,
        indicators:
          paneIndicatorOverride(paneId, symbol, timeframe) ?? baseline.indicators,
      };
      if (JSON.stringify(next) === JSON.stringify(before)) {
        return;
      }
      latest.current = next;
      setStored(next);
    };
    window.addEventListener(symbolChartPresetEventName(), refresh);
    window.addEventListener('chart-preferences-updated', refresh);
    window.addEventListener('storage', refresh);
    window.addEventListener('zonetrading:pane-indicators', refresh);

    return () => {
      window.removeEventListener(symbolChartPresetEventName(), refresh);
      window.removeEventListener('chart-preferences-updated', refresh);
      window.removeEventListener('storage', refresh);
      window.removeEventListener('zonetrading:pane-indicators', refresh);
    };
  }, [symbol, scope, paneId, timeframe]);
  const edit = useCallback(
    (patch: Partial<Pick<ChartPresetSetup, 'chartType' | 'indicators'>>) => {
      const before = latest.current;
      const next = { ...before, ...patch };
      if (patch.indicators !== undefined) {
        setPaneIndicatorOverride(paneId, symbol, timeframe, patch.indicators);
      }
      latest.current = next;
      setStored(next);
      if (before.presetId) {
        updateSymbolChartPreset(before.presetId, patch);
      } else {
        updateSharedChartSetup(patch);
      }
    },
    [paneId, symbol, timeframe],
  );
  const setChartType = useCallback(
    (value: SetStateAction<ChartType>) => {
      edit({
        chartType: typeof value === 'function' ? value(latest.current.chartType) : value,
      });
    },
    [edit],
  );
  const setActiveIndicators = useCallback(
    (value: SetStateAction<IndicatorType[]>) => {
      edit({
        indicators:
          typeof value === 'function' ? value(latest.current.indicators) : value,
      });
    },
    [edit],
  );
  const selectPreset = useCallback(
    (id?: string) => {
      setPaneIndicatorOverride(paneId, symbol, timeframe, undefined);
      setActiveSymbolChartPreset(symbol, timeframe, id);
      const next = { scope, ...getChartPresetSetup(symbol, id) };
      latest.current = next;
      setStored(next);
    },
    [symbol, timeframe, scope, paneId],
  );

  return {
    activePresetId: current.presetId,
    chartType: current.chartType,
    activeIndicators: current.indicators,
    setChartType,
    setActiveIndicators,
    selectPreset,
  };
}
