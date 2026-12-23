import { storage as localStorage } from '../../terminal-storage.ts';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useOverlayIndicatorSettings } from '../../../src/features/terminal/hooks/useOverlayIndicatorSettings.ts';
import { createSymbolChartPreset } from '../../../src/features/terminal/services/chartSymbolPresets.ts';

vi.mock('../../../src/features/terminal/services/store/store.tsx', () => {
  type MockAuthState = { user: { id: string } };
  const state: MockAuthState = { user: { id: 'demo-user' } };

  return {
    useAuthStore: Object.assign(
      (select: (state: MockAuthState) => unknown) => select(state),
      { getState: () => state },
    ),
  };
});
beforeEach(() => localStorage.clear());

it('syncs both overlay indicators between mounted charts while keeping their configurations separate', () => {
  const charts = renderHook(() => ({
    htf: useOverlayIndicatorSettings('ICT_HTF', 'single'),
    htfPane: useOverlayIndicatorSettings('ICT_HTF', 'chart-2'),
    profile: useOverlayIndicatorSettings('DYNAMIC_PROFILE', 'single'),
    profilePane: useOverlayIndicatorSettings('DYNAMIC_PROFILE', 'chart-1'),
  }));
  act(() => charts.result.current.htf.update({ num_htf1: 9 }));
  expect(charts.result.current.htfPane.values.num_htf1).toBe(9);
  act(() =>
    charts.result.current.profilePane.update({ resolution: 123, enablePoc: true }),
  );
  expect(charts.result.current.profile.values).toMatchObject({
    resolution: 123,
    enablePoc: true,
  });
  expect(charts.result.current.htf.values.num_htf1).toBe(9);
  charts.unmount();
  const restored = renderHook(() =>
    useOverlayIndicatorSettings('DYNAMIC_PROFILE', 'chart-4'),
  );
  expect(restored.result.current.values).toMatchObject({
    resolution: 123,
    enablePoc: true,
  });
});

it('inherits saved pane settings when there is no single chart configuration', () => {
  localStorage.setItem(
    'opencharts:indicator:ICT_HTF:demo-user:chart-2',
    JSON.stringify({ num_htf1: 8 }),
  );
  localStorage.setItem(
    'opencharts:indicator:ICT_HTF:other-user:single',
    JSON.stringify({ num_htf1: 20 }),
  );
  const chart = renderHook(() => useOverlayIndicatorSettings('ICT_HTF', 'single'));
  expect(chart.result.current.values.num_htf1).toBe(8);
  act(() => chart.result.current.update({ num_htf1: 10 }));
  expect(
    JSON.parse(localStorage.getItem('opencharts:indicator:ICT_HTF:demo-user:single')!)
      .num_htf1,
  ).toBe(10);
  expect(
    JSON.parse(localStorage.getItem('opencharts:indicator:ICT_HTF:other-user:single')!)
      .num_htf1,
  ).toBe(20);
});

it('keeps overlay indicator appearance isolated to the selected symbol preset', () => {
  localStorage.setItem(
    'opencharts:indicator:ICT_HTF:demo-user:single',
    JSON.stringify({ num_htf1: 8 }),
  );
  createSymbolChartPreset({
    id: 'overlay-profile',
    name: 'XAUUSD 1',
    symbol: 'XAUUSD',
    chartType: 'candles',
    indicators: ['ICT_HTF'],
    preferences: {},
  });

  const profile = renderHook(() =>
    useOverlayIndicatorSettings('ICT_HTF', 'preset:overlay-profile'),
  );
  expect(profile.result.current.values.num_htf1).toBe(8);
  act(() => profile.result.current.update({ num_htf1: 12 }));

  expect(profile.result.current.values.num_htf1).toBe(12);
  expect(
    JSON.parse(localStorage.getItem('opencharts:indicator:ICT_HTF:demo-user:single')!)
      .num_htf1,
  ).toBe(8);
});
