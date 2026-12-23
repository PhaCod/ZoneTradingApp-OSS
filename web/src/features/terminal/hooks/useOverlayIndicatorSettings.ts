import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useAdvancedIndicatorSetting } from '../integration/useAdvancedIndicatorSetting.ts';
import {
  normalizeOverlay,
  type OverlayKind,
  type Values,
} from '../lib/overlay-indicators/settings.ts';
import {
  getSharedChartIndicatorSetting,
  getSymbolChartPresetIndicatorSetting,
  saveSharedChartIndicatorSetting,
  saveSymbolChartPresetIndicatorSetting,
} from '../services/chartSymbolPresets.ts';
import { useAuthStore } from '../services/store/store.tsx';
const EVENT = 'overlay-indicator-settings-updated';
export function useOverlayIndicatorSettings(kind: OverlayKind, scope: string) {
  const instance = useAdvancedIndicatorSetting(kind, scope);
  const userId = useAuthStore((s) => s.user?.id);
  const prefix = `opencharts:indicator:${kind}:${userId ?? 'local'}`;
  const profileId = scope.startsWith('preset:') ? scope.slice('preset:'.length) : null;
  const subscribe = useCallback((refresh: () => void) => {
    window.addEventListener(EVENT, refresh);
    window.addEventListener('storage', refresh);
    window.addEventListener('chart-symbol-presets-updated', refresh);

    return () => {
      window.removeEventListener(EVENT, refresh);
      window.removeEventListener('storage', refresh);
      window.removeEventListener('chart-symbol-presets-updated', refresh);
    };
  }, []);
  const snapshot = useCallback(
    () =>
      (profileId ? getSymbolChartPresetIndicatorSetting(profileId, kind) : null) ??
      getSharedChartIndicatorSetting(kind),
    [prefix, kind, profileId],
  );
  const shared = useSyncExternalStore(subscribe, snapshot, () => null);
  const raw = instance.raw ?? shared;
  const values = useMemo(() => {
    try {
      return normalizeOverlay(kind, JSON.parse(raw ?? 'null'));
    } catch {
      return normalizeOverlay(kind, null);
    }
  }, [kind, raw]);
  const update = useCallback(
    (patch: Values) => {
      let current: Values;
      try {
        current = normalizeOverlay(
          kind,
          JSON.parse(instance.raw ?? snapshot() ?? 'null'),
        );
      } catch {
        current = normalizeOverlay(kind, null);
      }
      const serialized = JSON.stringify(normalizeOverlay(kind, { ...current, ...patch }));
      if (instance.update) {
        instance.update(serialized);
      } else if (profileId) {
        saveSymbolChartPresetIndicatorSetting(profileId, kind, serialized);
      } else {
        saveSharedChartIndicatorSetting(kind, serialized);
      }
      window.dispatchEvent(new Event(EVENT));
    },
    [kind, profileId, snapshot, instance.raw, instance.update],
  );

  return { values, update };
}
