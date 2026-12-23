import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useAdvancedIndicatorSetting } from '../integration/useAdvancedIndicatorSetting.ts';
import { normalizeIctSettings, type IctSettings } from '../lib/ict/settings.ts';
import {
  getSharedChartIndicatorSetting,
  getSymbolChartPresetIndicatorSetting,
  saveSharedChartIndicatorSetting,
  saveSymbolChartPresetIndicatorSetting,
} from '../services/chartSymbolPresets.ts';
import { useAuthStore } from '../services/store/store.tsx';

const eventName = 'ict-settings-updated';
export function useIctSettings(scope: string) {
  const instance = useAdvancedIndicatorSetting('ICT', scope);
  const userId = useAuthStore((s) => s.user?.id);
  const prefix = `opencharts:ict:${userId ?? 'local'}`;
  const profileId = scope.startsWith('preset:') ? scope.slice('preset:'.length) : null;
  const subscribe = useCallback((refresh: () => void) => {
    window.addEventListener(eventName, refresh);
    window.addEventListener('storage', refresh);
    window.addEventListener('chart-symbol-presets-updated', refresh);

    return () => {
      window.removeEventListener(eventName, refresh);
      window.removeEventListener('storage', refresh);
      window.removeEventListener('chart-symbol-presets-updated', refresh);
    };
  }, []);
  const snapshot = useCallback(
    () =>
      (profileId ? getSymbolChartPresetIndicatorSetting(profileId, 'ICT') : null) ??
      getSharedChartIndicatorSetting('ICT'),
    [prefix, profileId],
  );
  const shared = useSyncExternalStore(subscribe, snapshot, () => null);
  const raw = instance.raw ?? shared;
  const settings = useMemo(() => {
    try {
      return normalizeIctSettings(JSON.parse(raw ?? 'null'));
    } catch {
      return normalizeIctSettings(null);
    }
  }, [raw]);
  const update = useCallback(
    (patch: Partial<IctSettings>) => {
      let current: IctSettings;
      try {
        current = normalizeIctSettings(JSON.parse(instance.raw ?? snapshot() ?? 'null'));
      } catch {
        current = normalizeIctSettings(null);
      }
      const serialized = JSON.stringify(
        normalizeIctSettings({
          ...current,
          ...patch,
          inputs: { ...current.inputs, ...patch.inputs },
        }),
      );
      if (instance.update) {
        instance.update(serialized);
      } else if (profileId) {
        saveSymbolChartPresetIndicatorSetting(profileId, 'ICT', serialized);
      } else {
        saveSharedChartIndicatorSetting('ICT', serialized);
      }
      window.dispatchEvent(new Event(eventName));
    },
    [profileId, snapshot, instance.raw, instance.update],
  );

  return { settings, update };
}
