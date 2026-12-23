import { createContext, useContext } from 'react';
import {
  updateChartPreferences,
  type ChartPreferences,
} from '../../../hooks/useChartPreferences.ts';

export const ChartPreferenceUpdateContext =
  createContext<(patch: Partial<ChartPreferences>) => unknown>(updateChartPreferences);

export function useUpdateChartPreferences() {
  return useContext(ChartPreferenceUpdateContext);
}
