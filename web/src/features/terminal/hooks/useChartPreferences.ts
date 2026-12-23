import { useEffect, useState } from 'react';
import { DEFAULT_TOOLBAR_TIMEFRAMES } from '../pages/trading/toolbar-timeframes/model.ts';
import {
  defaultPriceLineStyle,
  type GlobalPriceLineStyle,
} from '../../chart-style/price-lines.ts';
import {
  applyGlobalAppearance,
  updateGlobalAppearance,
} from '../integration/appearance.ts';
import { normalizeChartTimeZone } from '../pages/trading/chartTimeZone.ts';
import { normalizeChartLineWidth } from '../pages/trading/chartTypes.ts';
import type { MagnetMode } from '../pages/trading/constants.ts';
import { api } from '../services/api.ts';
import {
  getChartContextPreferences,
  getSymbolChartPreset,
  isChartContextPreferenceProfile,
  saveChartContextPreferences,
  saveSymbolChartPresetPreferences,
  SYMBOL_CHART_PREFERENCE_KEYS,
  symbolChartPresetEventName,
} from '../services/chartSymbolPresets.ts';
import { useAuthStore } from '../services/store/store.tsx';
import { toast } from '../services/toast.ts';
import { hasCloudSession, markAccountSyncPending } from '../services/userSync.ts';
import {
  readTraderPrefs as readScopedTraderPrefs,
  writeTraderPrefs as writeScopedTraderPrefs,
} from './useTraderPreferences.ts';

export interface ChartPreferences extends GlobalPriceLineStyle {
  toolbarTimeframes: string;
  timeZone: string;
  colorSessionBreaks: string;
  sessionBreakWidth: string;
  sessionBreakStyle: string;
  showBidLine: boolean;
  showAskLine: boolean;
  overlayPositionsOnChart: boolean;
  /** Snap drawing anchors to nearby candle O/H/L/C values. */
  drawingMagnet: boolean;
  /** Magnet mode: off / weak (snap near) / strong (always snap to OHLC). */
  magnetMode: MagnetMode;
  /** Keep the drawing tool armed after each placement. */
  stayInDrawingMode: boolean;
  drawingToolbarOrientation: 'vertical' | 'horizontal';
  drawingToolbarStick: boolean;
  drawingToolbarGrouped: boolean;
  drawingToolbarDock: 'left' | 'right' | 'top' | 'bottom';
  /** Comma-separated favorite drawing tools, shown inline on the floating rail. */
  drawingToolFavorites: string;
  /** Plugin IDs that are currently active (persisted across page loads). */
  activePlugins: string[];
  activeIndicators: string[];
  // ── Appearance (Chart Settings dialog) ──
  /** Hex override for up candles; empty string = theme default. */
  candleUpColor: string;
  /** Hex override for down candles; empty string = theme default. */
  candleDownColor: string;
  candleUpWickColor: string;
  candleDownWickColor: string;
  candleUpBorderColor: string;
  candleDownBorderColor: string;
  colorChartLine: string;
  chartLineWidth: string;
  bubbleSettings: string;
  footprintSettings: string;
  // ── Color overrides (Chart Settings → Colors; empty = theme default) ──
  colorBackground: string;
  colorGrid: string;
  colorScaleText: string;
  colorCrosshair: string;
  colorCrosshairCursor: string;
  showCrosshairVertical: boolean;
  showCrosshairHorizontal: boolean;
  colorCrosshairVertical: string;
  colorCrosshairHorizontal: string;
  colorCrosshairTimeLabelBg: string;
  colorCrosshairTimeLabelText: string;
  crosshairTimeLabelFontSize: string;
  crosshairTimeLabelMarginBottom: string;
  colorBidLine: string;
  colorAskLine: string;
  colorPositionLong: string;
  colorPositionShort: string;
  colorOrderLine: string;
  colorTpLine: string;
  colorSlLine: string;
  colorCurrentPriceBg: string;
  colorCurrentPriceText: string;
  colorCurrentPriceLine: string;
  colorCurrentPriceCountdown: string;
  currentPriceLabelFontSize: string;
  currentPriceCountdownFontSize: string;
  currentPriceCountdownPaddingTop: string;
  currentPriceLabelWidth: string;
  currentPriceLabelMarginRight: string;
  currentPriceLabelGap: string;
  currentPriceLabelPaddingLeft: string;
  currentPriceLabelPaddingRight: string;
  currentPriceLabelPaddingY: string;
  currentPriceCountdownPosition: 'right' | 'left' | 'top' | 'bottom';
  priceScaleDecimals: string;
  extendTimeScale: boolean;
  orderLevelLabelMarginLeft: string;
  /** Global accent used by primary controls, positive states and chart up colors. */
  accentColor: string;
  // ── Chart templates ──
  /** Name of the template the chart currently tracks ("" = none). */
  activeChartTemplate: string;
  /** Auto-save settings changes back to the active template. */
  chartTemplateAutosave: boolean;
  showWicks: boolean;
  showCandleBorders: boolean;
  showVolume: boolean;
  showGrid: boolean;
  showWatermark: boolean;
  showCountdown: boolean;
  showOhlcLegend: boolean;
  showSymbolTimeframe: boolean;
  showBidAskSpread: boolean;
  // ── Challenge-aware overlays ──
  /** Master switch for rule-derived price lines (daily loss / max DD / target). */
  challengeOverlay: boolean;
  challengeDailyLossLine: boolean;
  challengeMaxDrawdownLine: boolean;
  challengeProfitTargetLine: boolean;
}

type TraderPrefs = Record<string, string>;

const CHART_PREFS_UPDATED_EVENT = 'chart-preferences-updated';
const SYMBOL_SCOPED_PREFERENCE_SET = new Set<string>(SYMBOL_CHART_PREFERENCE_KEYS);

/**
 * Fallbacks for keys a profile has never saved: a clean chart (no grid,
 * watermark, legend or quote lines) with chart shift on. Saved values win.
 */
export const DEFAULT_CHART_PREFS: ChartPreferences = {
  toolbarTimeframes: DEFAULT_TOOLBAR_TIMEFRAMES,
  ...defaultPriceLineStyle,
  timeZone: 'UTC',
  colorSessionBreaks: '',
  sessionBreakWidth: '1',
  sessionBreakStyle: 'dashed',
  showBidLine: false,
  showAskLine: false,
  overlayPositionsOnChart: true,
  drawingMagnet: false,
  magnetMode: 'none',
  stayInDrawingMode: false,
  drawingToolbarOrientation: 'horizontal',
  drawingToolbarStick: true,
  drawingToolbarGrouped: true,
  drawingToolbarDock: 'bottom',
  drawingToolFavorites: '',
  activePlugins: [],
  activeIndicators: [],
  candleUpColor: '',
  candleDownColor: '',
  candleUpWickColor: '',
  candleDownWickColor: '',
  candleUpBorderColor: '',
  candleDownBorderColor: '',
  colorChartLine: '',
  chartLineWidth: '2',
  bubbleSettings: '{}',
  footprintSettings: '{}',
  colorBackground: '',
  colorGrid: '',
  colorScaleText: '',
  colorCrosshair: '',
  colorCrosshairCursor: '',
  showCrosshairVertical: true,
  showCrosshairHorizontal: true,
  colorCrosshairVertical: '',
  colorCrosshairHorizontal: '',
  colorCrosshairTimeLabelBg: '',
  colorCrosshairTimeLabelText: '',
  crosshairTimeLabelFontSize: '11',
  crosshairTimeLabelMarginBottom: '4',
  colorBidLine: '',
  colorAskLine: '',
  colorPositionLong: '',
  colorPositionShort: '',
  colorOrderLine: '',
  colorTpLine: '',
  colorSlLine: '',
  colorCurrentPriceBg: '',
  colorCurrentPriceText: '',
  colorCurrentPriceLine: '',
  colorCurrentPriceCountdown: '',
  currentPriceLabelFontSize: '11',
  currentPriceCountdownFontSize: '',
  currentPriceCountdownPaddingTop: '1.5',
  currentPriceLabelWidth: '92',
  currentPriceLabelMarginRight: '4',
  currentPriceLabelGap: '4',
  currentPriceLabelPaddingLeft: '6',
  currentPriceLabelPaddingRight: '6',
  currentPriceLabelPaddingY: '3',
  currentPriceCountdownPosition: 'left',
  priceScaleDecimals: 'auto',
  extendTimeScale: true,
  orderLevelLabelMarginLeft: '8',
  accentColor: '',
  activeChartTemplate: '',
  chartTemplateAutosave: false,
  showWicks: true,
  showCandleBorders: true,
  showVolume: true,
  showGrid: false,
  showWatermark: false,
  showCountdown: true,
  showOhlcLegend: false,
  showSymbolTimeframe: false,
  showBidAskSpread: false,
  challengeOverlay: false,
  challengeDailyLossLine: false,
  challengeMaxDrawdownLine: false,
  challengeProfitTargetLine: false,
};

/** Boolean preference keys read straight through `toBool` with their default. */
const BOOL_PREF_KEYS = [
  'showBidLine',
  'showAskLine',
  'overlayPositionsOnChart',
  'drawingMagnet',
  'stayInDrawingMode',
  'drawingToolbarStick',
  'drawingToolbarGrouped',
  'showWicks',
  'showCandleBorders',
  'showVolume',
  'showGrid',
  'showWatermark',
  'showCountdown',
  'showOhlcLegend',
  'showSymbolTimeframe',
  'showBidAskSpread',
  'extendTimeScale',
  'showCrosshairVertical',
  'showCrosshairHorizontal',
  'challengeOverlay',
  'challengeDailyLossLine',
  'challengeMaxDrawdownLine',
  'challengeProfitTargetLine',
  'chartTemplateAutosave',
] as const;

/** String preference keys stored raw (empty string allowed). */
const STRING_PREF_KEYS = [
  'toolbarTimeframes',
  'candleUpWickColor',
  'candleDownWickColor',
  'timeZone',
  'colorSessionBreaks',
  'sessionBreakWidth',
  'sessionBreakStyle',
  'bubbleSettings',
  'footprintSettings',
  'chartLineWidth',
  'colorChartLine',
  'candleUpColor',
  'candleDownColor',
  'candleUpBorderColor',
  'candleDownBorderColor',
  'drawingToolbarOrientation',
  'drawingToolbarDock',
  'drawingToolFavorites',
  'colorBackground',
  'colorGrid',
  'colorScaleText',
  'colorCrosshair',
  'colorCrosshairCursor',
  'colorCrosshairVertical',
  'colorCrosshairHorizontal',
  'colorCrosshairTimeLabelBg',
  'colorCrosshairTimeLabelText',
  'crosshairTimeLabelFontSize',
  'crosshairTimeLabelMarginBottom',
  'colorBidLine',
  'colorAskLine',
  'colorPositionLong',
  'colorPositionShort',
  'colorOrderLine',
  'colorTpLine',
  'colorSlLine',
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
  'priceScaleDecimals',
  'orderLevelLabelMarginLeft',
  'accentColor',
  'activeChartTemplate',
] as const;

/**
 * Preference keys captured in a chart template snapshot — appearance, colors
 * and overlay choices. Deliberately excludes input behavior (magnet, stay-in-
 * drawing-mode) and the template bookkeeping keys themselves.
 */
export const TEMPLATE_PREF_KEYS = [
  'timeZone',
  'sessionBreakStyle',
  'colorSessionBreaks',
  'sessionBreakWidth',
  'bubbleSettings',
  'footprintSettings',
  'chartLineWidth',
  'colorChartLine',
  'showBidLine',
  'showAskLine',
  'overlayPositionsOnChart',
  'drawingToolbarOrientation',
  'drawingToolbarStick',
  'drawingToolbarGrouped',
  'drawingToolbarDock',
  'showWicks',
  'showVolume',
  'showGrid',
  'showWatermark',
  'showCountdown',
  'showOhlcLegend',
  'showSymbolTimeframe',
  'showBidAskSpread',
  'priceScaleDecimals',
  'extendTimeScale',
  'challengeOverlay',
  'challengeDailyLossLine',
  'challengeMaxDrawdownLine',
  'challengeProfitTargetLine',
  'colorGrid',
  'colorScaleText',
  'colorCrosshair',
  'colorCrosshairCursor',
  'colorCrosshairVertical',
  'colorCrosshairHorizontal',
  'colorCrosshairTimeLabelBg',
  'colorCrosshairTimeLabelText',
  'crosshairTimeLabelFontSize',
  'crosshairTimeLabelMarginBottom',
  'colorBidLine',
  'colorAskLine',
  'colorPositionLong',
  'colorPositionShort',
  'colorOrderLine',
  'colorTpLine',
  'colorSlLine',
  'drawingMagnet',
  'magnetMode',
  'stayInDrawingMode',
  'activeChartTemplate',
  'chartTemplateAutosave',
] as const;

export type TemplatePrefKey = (typeof TEMPLATE_PREF_KEYS)[number];

function toMagnetMode(input: string | undefined): MagnetMode | undefined {
  return input === 'weak' || input === 'strong' || input === 'none' ? input : undefined;
}

function dispatchChartPrefsUpdated(): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.dispatchEvent(new Event(CHART_PREFS_UPDATED_EVENT));
}

function syncChartPreferencesToAccount(next: TraderPrefs): void {
  if (!hasCloudSession()) {
    return;
  }
  api.savePreferences(next).catch((error: unknown) => {
    markAccountSyncPending();
    console.error('Failed to sync chart preferences.', error);
    toast.error(
      'Chart settings',
      'Could not sync settings to your account. Check the connection and try again.',
    );
  });
}

function toBool(input: string | undefined, fallback: boolean): boolean {
  if (input == null) {
    return fallback;
  }
  if (input === 'true') {
    return true;
  }
  if (input === 'false') {
    return false;
  }

  return fallback;
}

function toStringArray(input: string | undefined, fallback: string[]): string[] {
  if (input == null) {
    return fallback;
  }
  try {
    const parsed = JSON.parse(input);

    return Array.isArray(parsed) ? (parsed as string[]) : fallback;
  } catch {
    return fallback;
  }
}

export function getChartPreferencesFromStorage(profileId?: string): ChartPreferences {
  const prefs = readScopedTraderPrefs(useAuthStore.getState().user?.id);
  const result = { ...DEFAULT_CHART_PREFS };
  for (const key of BOOL_PREF_KEYS) {
    result[key] = toBool(prefs[key], DEFAULT_CHART_PREFS[key]);
  }
  for (const key of STRING_PREF_KEYS) {
    Object.assign(result, { [key]: prefs[key] ?? DEFAULT_CHART_PREFS[key] });
  }
  const legacyHorizontalPadding = prefs.currentPriceLabelPaddingX;
  result.currentPriceLabelPaddingLeft =
    prefs.currentPriceLabelPaddingLeft ??
    legacyHorizontalPadding ??
    DEFAULT_CHART_PREFS.currentPriceLabelPaddingLeft;
  result.currentPriceLabelPaddingRight =
    prefs.currentPriceLabelPaddingRight ??
    legacyHorizontalPadding ??
    DEFAULT_CHART_PREFS.currentPriceLabelPaddingRight;
  // Migrate the old boolean magnet flag to the tri-state when unset.
  result.chartLineWidth = String(normalizeChartLineWidth(prefs.chartLineWidth));
  result.timeZone = normalizeChartTimeZone(prefs.timeZone);
  result.sessionBreakWidth = ['0.1', '0.25', '0.5', '1', '2', '3', '4'].includes(
    prefs.sessionBreakWidth ?? '',
  )
    ? prefs.sessionBreakWidth!
    : '1';
  result.sessionBreakStyle = ['solid', 'dashed', 'dotted', 'dash-dot'].includes(
    prefs.sessionBreakStyle ?? '',
  )
    ? prefs.sessionBreakStyle!
    : 'dashed';
  result.priceScaleDecimals = /^(auto|[0-8])$/.test(prefs.priceScaleDecimals ?? '')
    ? prefs.priceScaleDecimals!
    : DEFAULT_CHART_PREFS.priceScaleDecimals;
  result.extendTimeScale = toBool(
    prefs.extendTimeScale,
    DEFAULT_CHART_PREFS.extendTimeScale,
  );
  result.magnetMode =
    toMagnetMode(prefs.magnetMode) ??
    (toBool(prefs.drawingMagnet, false) ? 'weak' : 'none');
  result.activePlugins = toStringArray(
    prefs.activePlugins,
    DEFAULT_CHART_PREFS.activePlugins,
  );
  result.activeIndicators = toStringArray(
    prefs.activeIndicators,
    DEFAULT_CHART_PREFS.activeIndicators,
  );
  if (profileId) {
    const contextPreferences = getChartContextPreferences(profileId);
    if (contextPreferences) {
      Object.assign(result, contextPreferences);
    } else {
      const profile = getSymbolChartPreset(profileId);
      if (profile) {
        Object.assign(result, profile.preferences);
      }
    }
  }

  return applyGlobalAppearance(result);
}

function persistChartPreferencePatch(
  patch: Partial<ChartPreferences>,
  syncAccount = true,
): TraderPrefs {
  const next: TraderPrefs = {
    ...readScopedTraderPrefs(useAuthStore.getState().user?.id),
  };
  for (const [key, value] of Object.entries(patch)) {
    if (value == null) {
      continue;
    }
    next[key] = typeof value === 'string' ? value : JSON.stringify(value);
  }

  const userId = useAuthStore.getState().user?.id;
  writeScopedTraderPrefs(next, userId);
  if (syncAccount) {
    syncChartPreferencesToAccount(next);
  }
  dispatchChartPrefsUpdated();

  return next;
}

export function updateChartPreferences(
  patch: Partial<ChartPreferences>,
  profileId?: string,
): TraderPrefs {
  patch = updateGlobalAppearance(patch);
  if (profileId) {
    const profilePatch: Record<string, string | boolean> = {};
    const globalPatch: Partial<ChartPreferences> = {};
    for (const [key, value] of Object.entries(patch)) {
      if (value == null) {
        continue;
      }
      if (
        SYMBOL_SCOPED_PREFERENCE_SET.has(key) &&
        (typeof value === 'string' || typeof value === 'boolean')
      ) {
        profilePatch[key] = value;
      } else {
        Object.assign(globalPatch, { [key]: value });
      }
    }
    const hasProfilePatch = Object.keys(profilePatch).length > 0;
    if (hasProfilePatch) {
      if (isChartContextPreferenceProfile(profileId)) {
        saveChartContextPreferences(
          profileId,
          profilePatch,
          getChartPreferencesFromStorage(),
          Object.keys(globalPatch).length === 0,
        );
      } else {
        saveSymbolChartPresetPreferences(
          profileId,
          profilePatch,
          Object.keys(globalPatch).length === 0,
        );
      }
    }
    if (Object.keys(globalPatch).length) {
      const next = persistChartPreferencePatch(globalPatch, !hasProfilePatch);
      if (hasProfilePatch) {
        syncChartPreferencesToAccount(next);
      }

      return next;
    }

    return readScopedTraderPrefs(useAuthStore.getState().user?.id);
  }

  return persistChartPreferencePatch(patch);
}

export function notifyChartPreferencesUpdated(): void {
  dispatchChartPrefsUpdated();
}

export function useChartPreferences(profileId?: string): ChartPreferences {
  const userId = useAuthStore((s) => s.user?.id);
  const [snapshot, setSnapshot] = useState(() => ({
    userId,
    profileId,
    prefs: getChartPreferencesFromStorage(profileId),
  }));
  let current = snapshot;
  if (snapshot.userId !== userId || snapshot.profileId !== profileId) {
    // Read the destination profile during the scope change, before the chart
    // can paint or save edits with the previous timeframe's settings.
    current = { userId, profileId, prefs: getChartPreferencesFromStorage(profileId) };
    setSnapshot(current);
  }

  useEffect(() => {
    const refresh = () =>
      setSnapshot({
        userId,
        profileId,
        prefs: getChartPreferencesFromStorage(profileId),
      });
    window.addEventListener('storage', refresh);
    window.addEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
    window.addEventListener(symbolChartPresetEventName(), refresh);
    refresh();

    return () => {
      window.removeEventListener('storage', refresh);
      window.removeEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
      window.removeEventListener(symbolChartPresetEventName(), refresh);
    };
  }, [userId, profileId]);

  return current.prefs;
}
