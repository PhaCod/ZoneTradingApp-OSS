/**
 * Crosshair visibility is owned by ChartPanel (chart preferences + active
 * plugins). Plugins never call chart.applyOptions themselves, so turning one off
 * always restores the user's crosshair without a detach-order dependency.
 */
export interface PluginCrosshairOverride {
  hideVertLine: boolean;
  hideHorzLine: boolean;
}

export function pluginCrosshairOverride(
  activePlugins: readonly string[],
): PluginCrosshairOverride {
  const has = (id: string) => activePlugins.includes(id);

  return {
    // Bar highlight / tooltip / delta tooltip draw their own vertical marker.
    hideVertLine: has('crosshair') || has('tooltip') || has('delta-tooltip'),
    // The delta tooltip draws its own price markers for up to two points.
    hideHorzLine: has('delta-tooltip'),
  };
}

export interface CrosshairLinePreferences {
  showVertical: boolean;
  showHorizontal: boolean;
}

/** Final line visibility after combining user preferences with plugin needs. */
export function resolveCrosshairVisibility(
  prefs: CrosshairLinePreferences,
  activePlugins: readonly string[],
): { vertVisible: boolean; horzVisible: boolean } {
  const override = pluginCrosshairOverride(activePlugins);

  return {
    vertVisible: prefs.showVertical && !override.hideVertLine,
    horzVisible: prefs.showHorizontal && !override.hideHorzLine,
  };
}
