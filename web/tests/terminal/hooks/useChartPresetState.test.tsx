import { storage as localStorage } from '../../terminal-storage.ts';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useChartPresetState } from '../../../src/features/terminal/hooks/useChartPresetState.ts';
import {
  getChartPreferencesFromStorage,
  updateChartPreferences,
  useChartPreferences,
} from '../../../src/features/terminal/hooks/useChartPreferences.ts';
import { getSharedChartSetup } from '../../../src/features/terminal/services/chartPresetState.ts';
import {
  createSymbolChartPreset,
  getSymbolChartPreset,
  setActiveSymbolChartPreset,
  setDefaultSymbolChartPreset,
} from '../../../src/features/terminal/services/chartSymbolPresets.ts';
import { useAuthStore } from '../../../src/features/terminal/services/store/store.tsx';
import { api } from '../../../src/features/terminal/services/api.ts';
import { setPaneIndicatorOverride } from '../../../src/features/terminal/integration/paneIndicatorOverrides.ts';

vi.mock('../../../src/features/terminal/services/api.ts', () => ({
  api: { savePreferences: vi.fn().mockResolvedValue({}) },
}));
const user = {
  id: 'preset-hook-user',
  email: 'preset@example.com',
  firstName: null,
  lastName: null,
  roles: [],
  status: 'active',
  createdAt: '2024-01-01T00:00:00Z',
};
const create = (id: string, color: string) =>
  createSymbolChartPreset({
    id,
    name: id,
    symbol: 'XAUUSD',
    chartType: 'line',
    indicators: ['RSI'],
    preferences: { candleUpColor: color, priceScaleDecimals: '5' },
  });

describe('chart preset state', () => {
  beforeEach(() => {
    localStorage.clear();
    useAuthStore.setState({ user });
    vi.mocked(api.savePreferences).mockClear();
  });
  afterEach(() => {
    act(() => useAuthStore.setState({ user: null }));
  });
  it('keeps a pane removal across refresh and remount without changing the saved preset', () => {
    createSymbolChartPreset({
      id: 'htf',
      name: 'HTF',
      symbol: 'XAUUSD',
      chartType: 'candles',
      indicators: ['ICT_HTF'],
      preferences: {},
    });
    setDefaultSymbolChartPreset('XAUUSD', '15m', 'htf');
    const hook = renderHook(() => useChartPresetState('XAUUSD', '15m', 'pane-a'));
    expect(hook.result.current.activeIndicators).toEqual(['ICT_HTF']);
    act(() => {
      setPaneIndicatorOverride('pane-a', 'XAUUSD', '15m', []);
      window.dispatchEvent(new Event('zonetrading:pane-indicators'));
      window.dispatchEvent(new Event('chart-preferences-updated'));
    });
    expect(hook.result.current.activeIndicators).toEqual([]);
    expect(getSymbolChartPreset('htf')?.indicators).toEqual(['ICT_HTF']);
    hook.unmount();
    const restored = renderHook(() => useChartPresetState('XAUUSD', '15m', 'pane-a'));
    const other = renderHook(() => useChartPresetState('XAUUSD', '15m', 'pane-b'));
    expect(restored.result.current.activeIndicators).toEqual([]);
    expect(other.result.current.activeIndicators).toEqual(['ICT_HTF']);
    act(() => restored.result.current.selectPreset('htf'));
    expect(restored.result.current.activeIndicators).toEqual(['ICT_HTF']);
  });
  it('saves edits to Shared across symbols/TFs and keeps a named preset isolated', () => {
    create('named', '#abcdef');
    const first = renderHook(() => useChartPresetState('EURUSD', '5m'));
    const second = renderHook(() => useChartPresetState('USSTEC', '1h'));
    act(() => {
      first.result.current.setChartType('footprint');
      first.result.current.setActiveIndicators(['EMA']);
    });
    expect(getSharedChartSetup()).toMatchObject({
      chartType: 'footprint',
      indicators: ['EMA'],
    });
    expect(second.result.current).toMatchObject({
      chartType: 'footprint',
      activeIndicators: ['EMA'],
      activePresetId: undefined,
    });
    act(() =>
      updateChartPreferences(
        { candleUpColor: '#123456' },
        first.result.current.activePresetId,
      ),
    );
    expect(getChartPreferencesFromStorage().candleUpColor).toBe('#123456');
    expect(getSymbolChartPreset('named')).toMatchObject({
      chartType: 'line',
      indicators: ['RSI'],
      preferences: { candleUpColor: '#abcdef' },
    });
    const saved = JSON.parse(localStorage.getItem(`trader_prefs:${user.id}`)!);
    expect(saved.chartSymbolContextPreferences).toBeUndefined();
    first.unmount();
    second.unmount();
    const reloaded = renderHook(() => useChartPresetState('USDJPY', '15m'));
    expect(reloaded.result.current).toMatchObject({
      chartType: 'footprint',
      activeIndicators: ['EMA'],
    });
  });
  it('applies the destination default and its settings on the first render without saving over it', () => {
    create('default', '#123456');
    create('temporary', '#abcdef');
    setDefaultSymbolChartPreset('XAUUSD', '5m', 'default');
    setActiveSymbolChartPreset('XAUUSD', '5m', 'temporary');
    const renders: { tf: string; id?: string; color: string; type: string }[] = [];
    const hook = renderHook(
      ({ tf }) => {
        const setup = useChartPresetState('XAUUSD', tf);
        const prefs = useChartPreferences(setup.activePresetId);
        renders.push({
          tf,
          id: setup.activePresetId,
          color: prefs.candleUpColor,
          type: setup.chartType,
        });

        return { setup, prefs };
      },
      { initialProps: { tf: '1m' } },
    );
    const saved = localStorage.getItem(`trader_prefs:${user.id}`);
    hook.rerender({ tf: '5m' });
    expect(
      renders
        .filter((r) => r.tf === '5m')
        .every((r) => r.id === 'default' && r.color === '' && r.type === 'line'),
    ).toBe(true);
    expect(hook.result.current.setup.activeIndicators).toEqual(['RSI']);
    expect(localStorage.getItem(`trader_prefs:${user.id}`)).toBe(saved);
  });
  it('lets Shared be edited temporarily, then reapplies the TF default on return', () => {
    create('default', '#123456');
    setDefaultSymbolChartPreset('XAUUSD', '5m', 'default');
    const hook = renderHook(({ tf }) => useChartPresetState('XAUUSD', tf), {
      initialProps: { tf: '5m' },
    });
    act(() => hook.result.current.selectPreset(undefined));
    act(() => {
      hook.result.current.setChartType('footprint');
      updateChartPreferences({ candleUpColor: '#abcdef' });
    });
    expect(hook.result.current.activePresetId).toBeUndefined();
    hook.rerender({ tf: '15m' });
    hook.rerender({ tf: '5m' });
    expect(hook.result.current).toMatchObject({
      activePresetId: 'default',
      chartType: 'line',
      activeIndicators: ['RSI'],
    });
    expect(getSymbolChartPreset('default')?.preferences.candleUpColor).toBe('#123456');
  });
  it('writes named edits only into that preset and keeps consecutive edits', () => {
    create('named', '#123456');
    setDefaultSymbolChartPreset('XAUUSD', '1h', 'named');
    const hook = renderHook(() => useChartPresetState('XAUUSD', '1h'));
    act(() => {
      hook.result.current.setChartType('footprint');
      hook.result.current.setActiveIndicators((current) => [...current, 'EMA']);
    });
    expect(getSymbolChartPreset('named')).toMatchObject({
      chartType: 'footprint',
      indicators: ['RSI', 'EMA'],
    });
    expect(getSharedChartSetup()).toMatchObject({ chartType: 'candles', indicators: [] });
  });
  it("does not carry an old account's preset across an account change", () => {
    create('named', '#123456');
    setDefaultSymbolChartPreset('XAUUSD', '1h', 'named');
    const hook = renderHook(() => useChartPresetState('XAUUSD', '1h'));
    act(() => useAuthStore.setState({ user: { ...user, id: 'another-account' } }));
    expect(hook.result.current).toMatchObject({
      activePresetId: undefined,
      chartType: 'candles',
      activeIndicators: [],
    });
  });
});
