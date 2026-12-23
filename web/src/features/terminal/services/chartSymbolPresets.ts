import { readIndicatorSettings } from '../hooks/indicatorSettingsStorage.ts';
import {
  getTraderPrefsStorageKey,
  readTraderPrefs,
  writeTraderPrefs,
} from '../hooks/useTraderPreferences.ts';
import { terminalStorage } from '../integration/storage.ts';
import type { IndicatorType } from '../lib/indicators.ts';
import type { ChartType } from '../pages/trading/chartTypes.ts';
import { api } from './api.ts';
import { useAuthStore } from './store/store.tsx';
import { toast } from './toast.ts';
import { hasCloudSession, markAccountSyncPending } from './userSync.ts';

export const SYMBOL_CHART_PREFERENCE_KEYS = [
  'timeZone',
  'colorSessionBreaks',
  'sessionBreakWidth',
  'sessionBreakStyle',
  'candleUpColor',
  'candleDownColor',
  'candleUpBorderColor',
  'candleDownBorderColor',
  'colorChartLine',
  'bubbleSettings',
  'footprintSettings',
  'chartLineWidth',
  'colorBackground',
  'colorGrid',
  'colorScaleText',
  'colorCrosshair',
  'colorCrosshairCursor',
  'showCrosshairVertical',
  'showCrosshairHorizontal',
  'colorCrosshairVertical',
  'colorCrosshairHorizontal',
  'colorCrosshairTimeLabelBg',
  'colorCrosshairTimeLabelText',
  'crosshairTimeLabelFontSize',
  'crosshairTimeLabelMarginBottom',
  'overlayPositionsOnChart',
  'colorBidLine',
  'colorAskLine',
  'showBidLine',
  'showAskLine',
  'showCountdown',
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
  'currentPriceLabelPaddingLeft',
  'currentPriceLabelPaddingRight',
  'currentPriceLabelPaddingY',
  'currentPriceCountdownPosition',
  'orderLevelLabelMarginLeft',
  'colorPositionLong',
  'colorPositionShort',
  'colorOrderLine',
  'colorTpLine',
  'colorSlLine',
  'challengeOverlay',
  'challengeDailyLossLine',
  'challengeMaxDrawdownLine',
  'challengeProfitTargetLine',
  'showWicks',
  'showCandleBorders',
  'showVolume',
  'showGrid',
  'showWatermark',
  'showOhlcLegend',
  'showSymbolTimeframe',
  'showBidAskSpread',
  'priceScaleDecimals',
  'extendTimeScale',
] as const;

export type SymbolChartPreferenceKey = (typeof SYMBOL_CHART_PREFERENCE_KEYS)[number];
export type SymbolChartPresetPreferences = Partial<
  Record<SymbolChartPreferenceKey, string | boolean>
>;

export interface SymbolChartPreset {
  id: string;
  name: string;
  symbol: string;
  chartType: ChartType;
  indicators: IndicatorType[];
  preferences: SymbolChartPresetPreferences;
  indicatorSettings: Record<string, string>;
}

const PRESETS_KEY = 'chartSymbolPresets';
const DEFAULTS_KEY = 'chartSymbolPresetDefaults';
const SELECTIONS_KEY = 'chartSymbolPresetSelections';
const CONTEXT_PREFERENCES_KEY = 'chartSymbolContextPreferences';
const SHARED_INDICATOR_SETTINGS_KEY = 'chartSharedIndicatorSettings';
const CONTEXT_PROFILE_PREFIX = 'chart-context:';
const UPDATED_EVENT = 'chart-symbol-presets-updated';
const INDICATOR_SETTING_KINDS = [
  'ICT',
  'ICT_HTF',
  'DYNAMIC_PROFILE',
  'SMC_FUSION',
] as const;
let sharedIndicatorCache:
  | {
      owner: string | null;
      raw: string | null;
      legacy: string | null;
      settings: Record<string, string>;
    }
  | undefined;

function currentUserId(): string | null {
  return useAuthStore.getState().user?.id ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSymbolChartPreset(value: unknown): value is SymbolChartPreset {
  if (!isRecord(value)) {
    return false;
  }

  return (
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.symbol === 'string' &&
    (value.chartType === 'candles' ||
      value.chartType === 'heikin-ashi' ||
      value.chartType === 'line' ||
      value.chartType === 'area' ||
      value.chartType === 'bars' ||
      value.chartType === 'bubble' ||
      value.chartType === 'footprint') &&
    Array.isArray(value.indicators) &&
    value.indicators.every((indicator) => typeof indicator === 'string') &&
    isRecord(value.preferences) &&
    Object.values(value.preferences).every(
      (preference) => typeof preference === 'string' || typeof preference === 'boolean',
    ) &&
    isRecord(value.indicatorSettings) &&
    Object.values(value.indicatorSettings).every((setting) => typeof setting === 'string')
  );
}

function decodePresets(raw: string | undefined): SymbolChartPreset[] {
  if (!raw) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.filter(isSymbolChartPreset);
  } catch (error) {
    console.error('Could not read saved symbol chart presets.', error);

    return [];
  }
}

export function getSymbolChartPresets(): SymbolChartPreset[] {
  return decodePresets(readTraderPrefs(currentUserId())[PRESETS_KEY]);
}

export function getSymbolChartPreset(
  id: string | null | undefined,
): SymbolChartPreset | undefined {
  return id ? getSymbolChartPresets().find((preset) => preset.id === id) : undefined;
}

function chartContextKey(symbol: string, timeframe: string): string {
  return JSON.stringify([symbol, timeframe]);
}

export function getChartContextPreferenceProfileId(...context: string[]): string {
  return `${CONTEXT_PROFILE_PREFIX}${encodeURIComponent(JSON.stringify(context))}`;
}

function parseChartContextProfileId(profileId: string): string | undefined {
  if (!profileId.startsWith(CONTEXT_PROFILE_PREFIX)) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(
      decodeURIComponent(profileId.slice(CONTEXT_PROFILE_PREFIX.length)),
    );

    return Array.isArray(parsed) &&
      parsed.length > 0 &&
      parsed.every((part) => typeof part === 'string')
      ? JSON.stringify(parsed)
      : undefined;
  } catch {
    return undefined;
  }
}

export function isChartContextPreferenceProfile(profileId: string): boolean {
  return parseChartContextProfileId(profileId) !== undefined;
}

export function getChartContextPreferences(
  profileId: string,
): SymbolChartPresetPreferences | undefined {
  const context = parseChartContextProfileId(profileId);
  if (!context) {
    return undefined;
  }
  const raw = readTraderPrefs(currentUserId())[CONTEXT_PREFERENCES_KEY];
  if (!raw) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      throw new Error('Saved chart-context preferences are not an object.');
    }
    if (!Object.prototype.hasOwnProperty.call(parsed, context)) {
      return undefined;
    }
    if (!isRecord(parsed[context])) {
      throw new Error('Saved chart-context preferences have an invalid profile.');
    }

    return Object.fromEntries(
      Object.entries(parsed[context]).filter(
        ([key, value]) =>
          SYMBOL_CHART_PREFERENCE_KEYS.includes(key as SymbolChartPreferenceKey) &&
          (typeof value === 'string' || typeof value === 'boolean'),
      ),
    ) as SymbolChartPresetPreferences;
  } catch (error) {
    console.error('Could not read saved chart-context preferences.', error);
    throw new Error(
      'Chart-context preferences could not be read; they were left unchanged.',
      { cause: error },
    );
  }
}

export function saveChartContextPreferences(
  profileId: string,
  patch: Record<string, string | boolean>,
  initialPreferences: object,
  syncAccount = true,
): void {
  const context = parseChartContextProfileId(profileId);
  if (!context) {
    throw new Error('The chart preference context is invalid.');
  }

  const userId = currentUserId();
  const current = readTraderPrefs(userId);
  let contexts: Record<string, unknown> = {};
  const rawContexts = current[CONTEXT_PREFERENCES_KEY];
  if (rawContexts) {
    try {
      const parsed: unknown = JSON.parse(rawContexts);
      if (!isRecord(parsed)) {
        throw new Error('Saved chart-context preferences are not an object.');
      }
      contexts = parsed;
    } catch (error) {
      console.error('Refusing to overwrite invalid chart-context preferences.', error);
      throw new Error(
        'Saved chart-context preferences could not be read, so they were left unchanged.',
        { cause: error },
      );
    }
  }

  const existing = isRecord(contexts[context])
    ? (contexts[context] as Record<string, unknown>)
    : {};
  const initial = Object.fromEntries(
    Object.entries(initialPreferences).filter(
      ([key, value]) =>
        SYMBOL_CHART_PREFERENCE_KEYS.includes(key as SymbolChartPreferenceKey) &&
        (typeof value === 'string' || typeof value === 'boolean'),
    ),
  );
  const cleanPatch = Object.fromEntries(
    Object.entries(patch).filter(
      ([key, value]) =>
        SYMBOL_CHART_PREFERENCE_KEYS.includes(key as SymbolChartPreferenceKey) &&
        (typeof value === 'string' || typeof value === 'boolean'),
    ),
  );
  contexts[context] = { ...initial, ...existing, ...cleanPatch };
  const next = { ...current, [CONTEXT_PREFERENCES_KEY]: JSON.stringify(contexts) };
  writeTraderPrefs(next, userId);
  window.dispatchEvent(new Event(UPDATED_EVENT));
  window.dispatchEvent(new Event('chart-preferences-updated'));
  if (!syncAccount || !hasCloudSession()) {
    return;
  }
  api.savePreferences(next).catch((error: unknown) => {
    markAccountSyncPending();
    console.error('Could not sync chart-context preferences to the account.', error);
    toast.error(
      'Chart settings',
      'Saved on this device, but chart settings could not sync to your account.',
    );
  });
}

function readChartContextMap(key: string): Record<string, string | null> {
  const raw = readTraderPrefs(currentUserId())[key];
  if (!raw) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      throw new Error('Saved chart preset assignments are not an object.');
    }
    for (const [key, id] of Object.entries(parsed)) {
      let context: unknown;
      try {
        context = JSON.parse(key);
      } catch {
        throw new Error('Saved chart preset assignment has an invalid chart context.');
      }
      if (
        !Array.isArray(context) ||
        context.length !== 2 ||
        context.some((part) => typeof part !== 'string') ||
        (id !== null && typeof id !== 'string')
      ) {
        throw new Error(
          'Saved chart preset assignment has an invalid context or preset ID.',
        );
      }
    }

    return parsed as Record<string, string | null>;
  } catch (error) {
    console.error('Could not read saved chart preset assignments.', error);
    throw new Error(
      'Chart preset assignments could not be read; they were left unchanged.',
      { cause: error },
    );
  }
}

function writeChartContextMap(key: string, map: Record<string, string | null>): void {
  const userId = currentUserId();
  const current = readTraderPrefs(userId);
  const next = { ...current, [key]: JSON.stringify(map) };
  writeTraderPrefs(next, userId);
  window.dispatchEvent(new Event(UPDATED_EVENT));
  window.dispatchEvent(new Event('chart-preferences-updated'));
  if (!hasCloudSession()) {
    return;
  }
  api.savePreferences(next).catch((error: unknown) => {
    markAccountSyncPending();
    console.error('Could not sync chart preset assignments to the account.', error);
    toast.error(
      'Chart presets',
      'Saved on this device, but preset assignments could not sync to your account.',
    );
  });
}

export function getDefaultSymbolChartPresetId(
  symbol: string,
  timeframe: string,
): string | undefined {
  const id = readChartContextMap(DEFAULTS_KEY)[chartContextKey(symbol, timeframe)];
  const preset = getSymbolChartPreset(id);

  return preset?.symbol === symbol ? preset.id : undefined;
}

export function setDefaultSymbolChartPreset(
  symbol: string,
  timeframe: string,
  presetId: string | undefined,
): void {
  const preset = getSymbolChartPreset(presetId);
  if (presetId && preset?.symbol !== symbol) {
    throw new Error(
      'Choose a preset for the same symbol before setting it as the default.',
    );
  }
  const defaults = readChartContextMap(DEFAULTS_KEY);
  const key = chartContextKey(symbol, timeframe);
  if (presetId) {
    defaults[key] = presetId;
  } else {
    delete defaults[key];
  }
  writeChartContextMap(DEFAULTS_KEY, defaults);
}

export function getActiveSymbolChartPresetId(
  symbol: string,
  timeframe: string,
): string | undefined {
  const key = chartContextKey(symbol, timeframe);
  const selections = readChartContextMap(SELECTIONS_KEY);
  if (Object.prototype.hasOwnProperty.call(selections, key)) {
    const id = selections[key];

    return getSymbolChartPreset(id)?.symbol === symbol ? (id ?? undefined) : undefined;
  }

  return getDefaultSymbolChartPresetId(symbol, timeframe);
}

export function setActiveSymbolChartPreset(
  symbol: string,
  timeframe: string,
  presetId: string | undefined,
): void {
  const preset = getSymbolChartPreset(presetId);
  if (presetId && preset?.symbol !== symbol) {
    throw new Error('Choose a preset for the same symbol as the current chart.');
  }
  const selections = readChartContextMap(SELECTIONS_KEY);
  selections[chartContextKey(symbol, timeframe)] = presetId ?? null;
  writeChartContextMap(SELECTIONS_KEY, selections);
}

export function getSharedChartIndicatorSetting(kind: string): string | null {
  const owner = currentUserId();
  // Account preferences own this key; cache on its value rather than the workspace bag.
  const raw = readTraderPrefs(owner)[SHARED_INDICATOR_SETTINGS_KEY] ?? null;
  const legacy =
    owner === 'demo-user' ? terminalStorage.getItem(getTraderPrefsStorageKey()) : null;
  if (
    !sharedIndicatorCache ||
    sharedIndicatorCache.owner !== owner ||
    sharedIndicatorCache.raw !== raw ||
    sharedIndicatorCache.legacy !== legacy
  ) {
    let settings: Record<string, string> = {};
    try {
      const saved: unknown = JSON.parse(raw ?? '{}');
      if (isRecord(saved)) {
        settings = Object.fromEntries(
          Object.entries(saved).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
          ),
        );
      }
    } catch {
      /* Keep local settings readable if account data is malformed. */
    }
    sharedIndicatorCache = { owner, raw, legacy, settings };
  }
  if (sharedIndicatorCache.settings[kind] !== undefined) {
    return sharedIndicatorCache.settings[kind]!;
  }
  const userId = owner ?? 'local';

  return kind === 'ICT'
    ? readIndicatorSettings(`opencharts:ict:${userId}`, 'opencharts:ict:local')
    : readIndicatorSettings(
        `opencharts:indicator:${kind}:${userId}`,
        `opencharts:indicator:${kind}:local`,
      );
}

export function saveSharedChartIndicatorSetting(
  kind: string,
  serializedSettings: string,
): void {
  const userId = currentUserId();
  const current = readTraderPrefs(userId);
  let settings: Record<string, string> = {};
  if (current[SHARED_INDICATOR_SETTINGS_KEY]) {
    const saved: unknown = JSON.parse(current[SHARED_INDICATOR_SETTINGS_KEY]);
    if (
      !isRecord(saved) ||
      !Object.values(saved).every((value) => typeof value === 'string')
    ) {
      throw new Error(
        'Shared indicator settings could not be read; saved settings were left unchanged.',
      );
    }
    settings = saved as Record<string, string>;
  }
  const next = {
    ...current,
    [SHARED_INDICATOR_SETTINGS_KEY]: JSON.stringify({
      ...settings,
      [kind]: serializedSettings,
    }),
  };
  writeTraderPrefs(next, userId);
  const prefix =
    kind === 'ICT'
      ? `opencharts:ict:${userId ?? 'local'}`
      : `opencharts:indicator:${kind}:${userId ?? 'local'}`;
  terminalStorage.setItem(`${prefix}:single`, serializedSettings);
  window.dispatchEvent(new Event(UPDATED_EVENT));
  window.dispatchEvent(new Event('chart-preferences-updated'));
  if (!hasCloudSession()) {
    return;
  }
  api.savePreferences(next).catch((error: unknown) => {
    markAccountSyncPending();
    console.error('Could not sync shared indicator settings to the account.', error);
    toast.error(
      'Shared settings',
      'Saved on this device, but shared indicator settings could not sync to your account.',
    );
  });
}

function captureSharedIndicatorSettings(): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const kind of INDICATOR_SETTING_KINDS) {
    const value = getSharedChartIndicatorSetting(kind);
    if (value !== null) {
      settings[kind] = value;
    }
  }

  return settings;
}

function writePresets(presets: SymbolChartPreset[], syncAccount = true): void {
  const userId = currentUserId();
  const current = readTraderPrefs(userId);
  const rawPresets = current[PRESETS_KEY];
  if (rawPresets) {
    try {
      const parsed: unknown = JSON.parse(rawPresets);
      if (!Array.isArray(parsed) || !parsed.every(isSymbolChartPreset)) {
        throw new Error('Saved symbol chart presets have an unsupported format.');
      }
    } catch (error) {
      console.error('Refusing to overwrite invalid saved symbol chart presets.', error);
      throw new Error(
        'Saved chart presets could not be read, so they were left unchanged.',
        { cause: error },
      );
    }
  }
  const next = { ...current, [PRESETS_KEY]: JSON.stringify(presets) };
  writeTraderPrefs(next, userId);
  window.dispatchEvent(new Event(UPDATED_EVENT));
  window.dispatchEvent(new Event('chart-preferences-updated'));
  if (!syncAccount || !hasCloudSession()) {
    return;
  }
  api.savePreferences(next).catch((error: unknown) => {
    markAccountSyncPending();
    console.error('Could not sync symbol chart presets to the account.', error);
    toast.error(
      'Chart presets',
      'Saved on this device, but could not sync presets to your account.',
    );
  });
}

export function createSymbolChartPreset(input: {
  id: string;
  name: string;
  symbol: string;
  chartType: ChartType;
  indicators: IndicatorType[];
  preferences: Partial<Record<SymbolChartPreferenceKey, string | boolean>>;
  indicatorSettings?: Record<string, string>;
}): SymbolChartPreset {
  const currentPrefs = readTraderPrefs(currentUserId());
  const inherited = input.indicatorSettings ?? captureSharedIndicatorSettings();
  const preset: SymbolChartPreset = {
    ...input,
    preferences: Object.fromEntries(
      SYMBOL_CHART_PREFERENCE_KEYS.flatMap((key) => {
        const value = input.preferences[key];

        return typeof value === 'string' || typeof value === 'boolean'
          ? [[key, value]]
          : [];
      }),
    ),
    indicatorSettings: { ...inherited },
  };
  const presets = decodePresets(currentPrefs[PRESETS_KEY]);
  writePresets([...presets, preset]);

  return preset;
}

export function updateSymbolChartPreset(
  id: string,
  patch: Partial<
    Pick<
      SymbolChartPreset,
      'name' | 'symbol' | 'chartType' | 'indicators' | 'preferences' | 'indicatorSettings'
    >
  >,
  syncAccount = true,
): void {
  const presets = getSymbolChartPresets();
  const index = presets.findIndex((preset) => preset.id === id);
  if (index < 0) {
    console.error(
      'Could not save changes because the selected chart preset is unavailable.',
      id,
    );
    toast.error(
      'Chart presets',
      'The selected chart preset could not be found; changes were not saved.',
    );

    return;
  }
  const current = presets[index]!;
  presets[index] = {
    ...current,
    ...patch,
    preferences: patch.preferences
      ? { ...current.preferences, ...patch.preferences }
      : current.preferences,
    indicatorSettings: patch.indicatorSettings
      ? { ...current.indicatorSettings, ...patch.indicatorSettings }
      : current.indicatorSettings,
  };
  writePresets(presets, syncAccount);
}

export function saveSymbolChartPresetIndicatorSetting(
  id: string,
  kind: string,
  serializedSettings: string,
): void {
  updateSymbolChartPreset(id, { indicatorSettings: { [kind]: serializedSettings } });
}

export function getSymbolChartPresetIndicatorSetting(
  id: string,
  kind: string,
): string | null {
  return getSymbolChartPreset(id)?.indicatorSettings[kind] ?? null;
}

export function saveSymbolChartPresetPreferences(
  id: string,
  patch: Record<string, string | boolean>,
  syncAccount = true,
): void {
  updateSymbolChartPreset(
    id,
    {
      preferences: Object.fromEntries(
        Object.entries(patch).filter(([key]) =>
          SYMBOL_CHART_PREFERENCE_KEYS.includes(key as SymbolChartPreferenceKey),
        ),
      ) as SymbolChartPresetPreferences,
    },
    syncAccount,
  );
}

export function symbolChartPresetEventName(): string {
  return UPDATED_EVENT;
}
