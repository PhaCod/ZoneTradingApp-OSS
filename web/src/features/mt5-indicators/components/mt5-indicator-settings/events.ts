export const MT5_SETTINGS_EVENT = 'zonetrading:mt5-indicator-settings';

export function openMt5IndicatorSettings(scope: string, instanceId?: string) {
  window.dispatchEvent(
    new CustomEvent(MT5_SETTINGS_EVENT, { detail: { scope, instanceId } }),
  );
}
