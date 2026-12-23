import { useCallback, useMemo } from 'react';
import {
  getChartPreferencesFromStorage,
  updateChartPreferences,
  useChartPreferences,
} from '../../hooks/useChartPreferences.ts';
import {
  chartPluginListFromKey,
  chartPluginListKey,
  toggleChartPluginId,
} from '../../lib/chart-plugins/plugin-list.ts';

export function useTradingPlugins() {
  // Global chart plugins follow the owner-scoped preference store (login/logout,
  // other tabs and template loads); the key keeps the array identity stable.
  const storedPluginsKey = chartPluginListKey(useChartPreferences().activePlugins);

  const activePlugins = useMemo(
    () => chartPluginListFromKey(storedPluginsKey),
    [storedPluginsKey],
  );

  const handleTogglePlugin = useCallback((id: string) => {
    // Read the latest stored list so rapid toggles never drop an earlier one.
    const latest = getChartPreferencesFromStorage().activePlugins;
    updateChartPreferences({ activePlugins: toggleChartPluginId(latest, id) });
  }, []);

  // Template load — replace the whole plugin list at once.
  const handleSetPlugins = useCallback((ids: string[]) => {
    updateChartPreferences({ activePlugins: [...ids] });
  }, []);

  return { activePlugins, handleTogglePlugin, handleSetPlugins };
}
