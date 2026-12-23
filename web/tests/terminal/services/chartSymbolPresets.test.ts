import { storage as localStorage } from '../../terminal-storage.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getChartPreferencesFromStorage,
  updateChartPreferences,
} from '../../../src/features/terminal/hooks/useChartPreferences.ts';
import { api } from '../../../src/features/terminal/services/api.ts';
import { getPreferenceNamespace } from '../../../src/features/account-preferences/store.ts';
import { useAuthStore } from '../../../src/features/terminal/services/store/store.tsx';
import {
  createSymbolChartPreset,
  getChartContextPreferenceProfileId,
  getActiveSymbolChartPresetId,
  getDefaultSymbolChartPresetId,
  getSymbolChartPreset,
  getSymbolChartPresetIndicatorSetting,
  getSymbolChartPresets,
  getSharedChartIndicatorSetting,
  saveSharedChartIndicatorSetting,
  SYMBOL_CHART_PREFERENCE_KEYS,
  saveSymbolChartPresetIndicatorSetting,
  setActiveSymbolChartPreset,
  setDefaultSymbolChartPreset,
} from '../../../src/features/terminal/services/chartSymbolPresets.ts';

vi.mock('../../../src/features/terminal/services/api.ts', () => ({
  api: { savePreferences: vi.fn().mockResolvedValue(undefined) },
}));

const user = {
  id: 'preset-test-user',
  email: 'preset@example.com',
  firstName: null,
  lastName: null,
  roles: [],
  status: 'active',
  createdAt: '2024-01-01T00:00:00Z',
};

function createPreset(id: string, name: string, priceScaleDecimals: string) {
  return createSymbolChartPreset({
    id,
    name,
    symbol: 'XAUUSD',
    chartType: 'candles',
    indicators: ['EMA'],
    preferences: {
      ...getChartPreferencesFromStorage(),
      priceScaleDecimals,
    },
  });
}

describe('symbol chart presets', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(api.savePreferences).mockReset().mockResolvedValue({});
    useAuthStore.setState({ user });
    localStorage.setItem(
      `trader_prefs:${user.id}`,
      JSON.stringify({ priceScaleDecimals: '3', candleUpColor: '#123456' }),
    );
    localStorage.setItem(
      `opencharts:ict:${user.id}:single`,
      JSON.stringify({ enabled: true, inputs: { showFvg: false } }),
    );
  });

  afterEach(() => {
    useAuthStore.setState({ user: null });
    localStorage.clear();
    vi.restoreAllMocks();
  });
  it.each(['ICT', 'ICT_HTF', 'DYNAMIC_PROFILE', 'SMC_FUSION'])(
    'saves shared %s settings into the account and restores them without a pane-local copy',
    (kind) => {
      const before = createPreset('isolated', 'Isolated', '5');
      localStorage.setItem('user', JSON.stringify(user));
      localStorage.setItem('access_token', 'account-session');
      const serialized = JSON.stringify({
        enabled: true,
        visible: false,
        customSetting: 12,
      });
      saveSharedChartIndicatorSetting(kind, serialized);
      const prefix =
        kind === 'ICT'
          ? `opencharts:ict:${user.id}`
          : `opencharts:indicator:${kind}:${user.id}`;
      expect(localStorage.getItem(`${prefix}:single`)).toBe(serialized);
      localStorage.removeItem(`${prefix}:single`);
      expect(getSharedChartIndicatorSetting(kind)).toBe(serialized);
      expect(getSymbolChartPreset('isolated')).toEqual(before);
      // Signed-in account values live in the revisioned account preferences.
      expect(getPreferenceNamespace('trader')).toMatchObject({
        chartSharedIndicatorSettings: expect.stringContaining('customSetting'),
      });
      const fresh = createPreset('inherited', 'Inherited', '3');
      expect(fresh.indicatorSettings[kind]).toBe(serialized);
    },
  );

  it('starts presets from the current account settings without changing shared defaults', () => {
    const first = createPreset('xau-1', 'XAUUSD 1', '3');

    expect(first.preferences).toMatchObject({
      priceScaleDecimals: '3',
      // Theme-following candle colors are stored as empty account values.
      candleUpColor: '',
    });
    expect(first.indicatorSettings.ICT).toBe(
      localStorage.getItem(`opencharts:ict:${user.id}:single`),
    );
    expect(
      JSON.parse(localStorage.getItem(`trader_prefs:${user.id}`)!).priceScaleDecimals,
    ).toBe('3');
  });

  it('keeps named presets for the same symbol isolated and account-persisted', () => {
    createPreset('xau-1', 'XAUUSD 1', '3');
    createPreset('xau-2', 'XAUUSD 2', '5');

    updateChartPreferences({ priceScaleDecimals: '6' }, 'xau-1');
    saveSymbolChartPresetIndicatorSetting(
      'xau-1',
      'ICT',
      JSON.stringify({ enabled: false }),
    );

    expect(getChartPreferencesFromStorage('xau-1').priceScaleDecimals).toBe('6');
    expect(getChartPreferencesFromStorage('xau-2').priceScaleDecimals).toBe('5');
    expect(getChartPreferencesFromStorage().priceScaleDecimals).toBe('3');
    expect(getSymbolChartPresetIndicatorSetting('xau-1', 'ICT')).toBe(
      JSON.stringify({ enabled: false }),
    );
    expect(getSymbolChartPresetIndicatorSetting('xau-2', 'ICT')).toBe(
      localStorage.getItem(`opencharts:ict:${user.id}:single`),
    );

    const saved = JSON.parse(
      localStorage.getItem(`trader_prefs:${user.id}`)!,
    ).chartSymbolPresets;
    expect(JSON.parse(saved)).toHaveLength(2);
    expect(getSymbolChartPreset('xau-2')?.name).toBe('XAUUSD 2');
    expect(getSymbolChartPresets().map((preset) => preset.id)).toEqual([
      'xau-1',
      'xau-2',
    ]);
  });

  it('stores active and default presets by symbol and timeframe', () => {
    createPreset('xau-15m', 'XAUUSD 15m', '3');
    createPreset('xau-1h', 'XAUUSD 1h', '5');

    setDefaultSymbolChartPreset('XAUUSD', '15m', 'xau-15m');
    setActiveSymbolChartPreset('XAUUSD', '1h', 'xau-1h');

    expect(getDefaultSymbolChartPresetId('XAUUSD', '15m')).toBe('xau-15m');
    expect(getActiveSymbolChartPresetId('XAUUSD', '15m')).toBe('xau-15m');
    expect(getActiveSymbolChartPresetId('XAUUSD', '1h')).toBe('xau-1h');
    expect(getActiveSymbolChartPresetId('XAUUSD', '4h')).toBeUndefined();

    setActiveSymbolChartPreset('XAUUSD', '15m', undefined);
    expect(getActiveSymbolChartPresetId('XAUUSD', '15m')).toBeUndefined();
    expect(getDefaultSymbolChartPresetId('XAUUSD', '15m')).toBe('xau-15m');
  });

  it('isolates chart-context settings while migrating the current shared baseline', () => {
    const eurProfile = getChartContextPreferenceProfileId('single', 'EURUSD', '15m');
    const xauProfile = getChartContextPreferenceProfileId('single', 'XAUUSD', '15m');

    expect(getChartPreferencesFromStorage(eurProfile).priceScaleDecimals).toBe('3');
    expect(getChartPreferencesFromStorage(xauProfile).priceScaleDecimals).toBe('3');

    updateChartPreferences({ priceScaleDecimals: '2' }, eurProfile);

    expect(getChartPreferencesFromStorage(eurProfile).priceScaleDecimals).toBe('2');
    expect(getChartPreferencesFromStorage(xauProfile).priceScaleDecimals).toBe('3');
    expect(getChartPreferencesFromStorage().priceScaleDecimals).toBe('3');

    updateChartPreferences({ priceScaleDecimals: '5' }, xauProfile);
    expect(getChartPreferencesFromStorage(eurProfile).priceScaleDecimals).toBe('2');
    expect(getChartPreferencesFromStorage(xauProfile).priceScaleDecimals).toBe('5');
  });

  it('keeps the time extension preference scoped to a preset', () => {
    const first = createPreset('xau-time-1', 'XAUUSD 1', '3');
    const second = createPreset('xau-time-2', 'XAUUSD 2', '5');

    updateChartPreferences({ extendTimeScale: false }, first.id);

    expect(getChartPreferencesFromStorage(first.id).extendTimeScale).toBe(false);
    expect(getChartPreferencesFromStorage(second.id).extendTimeScale).toBe(true);
    expect(getChartPreferencesFromStorage().extendTimeScale).toBe(true);
  });

  it('rejects a default preset assigned to another symbol', () => {
    createPreset('xau-default', 'XAUUSD', '3');
    expect(() => setDefaultSymbolChartPreset('EURUSD', '15m', 'xau-default')).toThrow(
      'same symbol',
    );
  });

  it('keeps preset preference keys unique and protects malformed assignments', () => {
    expect(new Set(SYMBOL_CHART_PREFERENCE_KEYS).size).toBe(
      SYMBOL_CHART_PREFERENCE_KEYS.length,
    );
    const rawPrefs = JSON.parse(localStorage.getItem(`trader_prefs:${user.id}`)!);
    rawPrefs.chartSymbolPresetDefaults = JSON.stringify({ invalid: 'xau-id' });
    localStorage.setItem(`trader_prefs:${user.id}`, JSON.stringify(rawPrefs));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => setDefaultSymbolChartPreset('XAUUSD', '15m', undefined)).toThrow(
      'assignments could not be read',
    );
    expect(
      JSON.parse(localStorage.getItem(`trader_prefs:${user.id}`)!)
        .chartSymbolPresetDefaults,
    ).toBe(JSON.stringify({ invalid: 'xau-id' }));
  });

  it('uploads the preset JSON with the signed-in account preferences', () => {
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('access_token', 'account-session');
    createPreset('xau-cloud', 'XAUUSD Cloud', '4');

    expect(getPreferenceNamespace('trader')).toMatchObject({
      chartSymbolPresets: expect.stringContaining('XAUUSD Cloud'),
    });
    expect(api.savePreferences).not.toHaveBeenCalled();
  });

  it('does not overwrite unreadable saved presets during a migration', () => {
    const raw = '{invalid-json';
    localStorage.setItem(
      `trader_prefs:${user.id}`,
      JSON.stringify({ chartSymbolPresets: raw, priceScaleDecimals: '3' }),
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => createPreset('xau-protected', 'XAUUSD', '3')).toThrow(
      'Saved chart presets could not be read',
    );
    expect(
      JSON.parse(localStorage.getItem(`trader_prefs:${user.id}`)!).chartSymbolPresets,
    ).toBe(raw);
  });
});
