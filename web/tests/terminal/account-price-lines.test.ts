import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { sessionStore } from '../../src/features/auth/session.ts';
import { styleStore } from '../../src/features/chart-style/store.ts';
import { useAccountAppearanceSync } from '../../src/features/chart-style/useAccountAppearanceSync.ts';
import {
  getThemeSnapshot,
  setThemePreference,
  setThemeStorageOwner,
  subscribeTheme,
} from '../../src/shared/theme/theme.ts';
import {
  getAppearanceSnapshot,
  setAppearance,
  setAppearanceOwner,
} from '../../src/shared/theme/appearance.ts';
import {
  defaultChartStyle,
  parseChartStyle,
} from '../../src/features/chart-style/types.ts';
import { parsePriceLineStyle } from '../../src/features/chart-style/price-lines.ts';
import {
  applyGlobalAppearance,
  configureTerminalAppearance,
  updateGlobalAppearance,
} from '../../src/features/terminal/integration/appearance.ts';
import {
  DEFAULT_CHART_PREFS,
  getChartPreferencesFromStorage,
} from '../../src/features/terminal/hooks/useChartPreferences.ts';
import { RESET_BY_TAB } from '../../src/features/terminal/pages/trading/chart-settings-dialog/settings.ts';
import {
  createIndicator,
  migrateIndicator,
} from '../../src/features/indicators/registry/index.ts';

describe('account price line ownership', () => {
  it('defaults the countdown to the left while preserving explicit saved positions', () => {
    expect(parsePriceLineStyle({}).currentPriceCountdownPosition).toBe('left');
    expect(parseChartStyle({}).currentPriceCountdownPosition).toBe('left');
    expect(DEFAULT_CHART_PREFS.currentPriceCountdownPosition).toBe('left');
    expect(RESET_BY_TAB.price?.currentPriceCountdownPosition).toBe('left');
    for (const position of ['left', 'right', 'top', 'bottom']) {
      expect(
        parsePriceLineStyle({ currentPriceCountdownPosition: position })
          .currentPriceCountdownPosition,
      ).toBe(position);
    }
  });
  it('does not create a default-theme write that can conflict with another profile edit', () => {
    sessionStore.set({
      accessToken: 'test',
      refreshToken: 'test',
      user: { id: 'unset-theme', email: 'theme@example.test' },
    });
    const hook = renderHook(() => useAccountAppearanceSync());
    const store = styleStore('unset-theme');
    act(() => store.setSync('saved'));
    expect(store.getSnapshot().dirty).toBe(false);
    expect(store.getSnapshot().document.applicationAppearance).toBeNull();
    hook.unmount();
    sessionStore.set(null);
    setThemeStorageOwner();
    setAppearanceOwner();
  });

  it('isolates theme caches by account, including storage events from another owner', () => {
    const unsubscribe = subscribeTheme(() => {});
    setThemeStorageOwner('theme-first');
    setAppearanceOwner('theme-first');
    setThemePreference('dark');
    setAppearance({ preset: 'mint', accent: '#14b8a6', vibrant: true });
    setThemeStorageOwner('theme-second');
    setAppearanceOwner('theme-second');
    setThemePreference('light');
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'zonetrading.theme.theme-first',
        newValue: 'dark',
      }),
    );
    expect(getThemeSnapshot().theme).toBe('light');
    expect(getAppearanceSnapshot().preset).toBe('default');
    setThemeStorageOwner('theme-first');
    setAppearanceOwner('theme-first');
    expect(getThemeSnapshot().preference).toBe('dark');
    expect(getAppearanceSnapshot().accent).toBe('#14b8a6');
    setThemeStorageOwner();
    setAppearanceOwner();
    unsubscribe();
  });
  it('roundtrips all three line families and application appearance with old-profile defaults', () => {
    const style = parseChartStyle({
      bidLineWidth: '3',
      askLineStyle: 'solid',
      colorBidLabelBg: '#123456',
      bidLabelTitle: 'Quote',
      askLabelVisible: false,
      currentPriceLabelFontSize: '17',
      applicationAppearance: {
        preference: 'system',
        accent: '#14b8a6',
        preset: 'mint',
        vibrant: true,
      },
    });
    expect(style).toMatchObject({
      bidLineWidth: '3',
      askLineStyle: 'solid',
      colorBidLabelBg: '#123456',
      bidLabelTitle: 'Quote',
      askLabelVisible: false,
      currentPriceLabelFontSize: '17',
      applicationAppearance: { preference: 'system' },
    });
    expect(parseChartStyle({ version: 1, background: '#111111' }).bidLineStyle).toBe(
      'dashed',
    );
    expect(
      parsePriceLineStyle({
        bidLineWidth: '99',
        currentPriceLabelFontSize: 'NaN',
        colorAskLabelText: 'transparent',
        askLineStyle: 'invalid',
      }),
    ).toMatchObject({
      bidLineWidth: '1',
      currentPriceLabelFontSize: '11',
      colorAskLabelText: '#ffffff',
      askLineStyle: 'dashed',
    });
  });

  it('applies styles across panes without globalizing quote-line visibility', () => {
    const edits: unknown[] = [];
    configureTerminalAppearance(
      {
        ...defaultChartStyle,
        bidLineWidth: '4',
        colorAskLine: '#abcdef',
        currentPriceLabelFontSize: '18',
      },
      (patch) => edits.push(patch),
    );
    const prefs = getChartPreferencesFromStorage();
    const pane = applyGlobalAppearance({
      ...prefs,
      showAskLine: false,
      showBidLine: true,
    });
    expect(pane).toMatchObject({
      bidLineWidth: '4',
      colorAskLine: '#abcdef',
      currentPriceLabelFontSize: '18',
      showAskLine: false,
      showBidLine: true,
    });
    expect(
      updateGlobalAppearance({
        askLineWidth: '2',
        currentPriceLineStyle: 'solid',
        showAskLine: true,
      }),
    ).toEqual({ showAskLine: true });
    expect(edits).toEqual([{ askLineWidth: '2', currentPriceLineStyle: 'solid' }]);
    configureTerminalAppearance(defaultChartStyle, () => {});
  });

  it('preserves old structure semantics and style without mutating the source instance', () => {
    const source = {
      id: 'old',
      definitionId: 'ict.market-structure',
      version: 1,
      enabled: true,
      inputs: { pivotLength: 5, lineWidth: 3 },
      style: {},
    };
    expect(migrateIndicator(source)?.inputs).toMatchObject({
      structureMode: 'swing',
      mssConfirmation: 'displacement',
      mssLineWidth: 3,
      msbLineWidth: 3,
    });
    expect(source.inputs).toEqual({ pivotLength: 5, lineWidth: 3 });
    expect(createIndicator('ict.market-structure').inputs).toMatchObject({
      structureMode: 'internal',
      mssConfirmation: 'close',
      textSize: 8,
      msbLineStyle: 'solid',
    });
  });
});
