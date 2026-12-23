export type PreferenceMap = Record<string, string>;

const DEVICE_ONLY_PREFERENCE_KEYS = [
  'orderLevelLabelMarginLeft',
  'colorCurrentPriceBg',
  'colorCurrentPriceText',
  'colorCurrentPriceLine',
  'colorCurrentPriceCountdown',
  'currentPriceLabelFontSize',
  'currentPriceCountdownFontSize',
  'currentPriceCountdownPaddingTop',
  'currentPriceLabelWidth',
  'currentPriceLabelMarginRight',
  'currentPriceLabelGap',
  'currentPriceLabelPaddingX',
  'currentPriceLabelPaddingLeft',
  'currentPriceLabelPaddingRight',
  'currentPriceLabelPaddingY',
  'currentPriceCountdownPosition',
] as const;

export function getAccountPreferences(preferences: PreferenceMap): PreferenceMap {
  const accountPreferences = { ...preferences };
  for (const key of DEVICE_ONLY_PREFERENCE_KEYS) {
    delete accountPreferences[key];
  }

  return accountPreferences;
}

export function getDevicePreferences(preferences: PreferenceMap): PreferenceMap {
  return Object.fromEntries(
    DEVICE_ONLY_PREFERENCE_KEYS.flatMap((key) =>
      preferences[key] === undefined ? [] : [[key, preferences[key]]],
    ),
  );
}
