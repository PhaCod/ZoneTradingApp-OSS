import { storage as localStorage } from '../../terminal-storage.ts';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useIctSettings } from '../../../src/features/terminal/hooks/useIctSettings.ts';
import {
  createSymbolChartPreset,
  getSymbolChartPresetIndicatorSetting,
} from '../../../src/features/terminal/services/chartSymbolPresets.ts';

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
it('retains existing local inputs and line styles when first saving to the signed-in chart key', () => {
  localStorage.setItem(
    'opencharts:ict:local:single',
    JSON.stringify({
      inputs: { asiaTime: '2100-0100', liqPivotLookback: 12 },
      appearance: { lines: { pdh: { lineColor: '#ff0000' } } },
    }),
  );
  const { result } = renderHook(() => useIctSettings('single'));
  expect(result.current.settings.inputs.asiaTime).toBe('2100-0100');
  act(() =>
    result.current.update({
      appearance: {
        ...result.current.settings.appearance,
        lines: { ...result.current.settings.appearance.lines, pdl: { lineWidth: 0.2 } },
      },
    }),
  );
  const saved = JSON.parse(localStorage.getItem('opencharts:ict:demo-user:single')!);
  expect(saved.inputs).toMatchObject({ asiaTime: '2100-0100', liqPivotLookback: 12 });
  expect(saved.appearance.lines).toMatchObject({
    pdh: { lineColor: '#ff0000' },
    pdl: { lineWidth: 0.2 },
  });
});

it('updates inputs, appearance and visibility in every mounted chart and restores them after a layout change', () => {
  const single = renderHook(() => useIctSettings('single'));
  const first = renderHook(() => useIctSettings('chart-1'));
  const second = renderHook(() => useIctSettings('chart-2'));
  act(() =>
    single.result.current.update({
      inputs: { ...single.result.current.settings.inputs, liqPivotLookback: 14 },
    }),
  );
  expect(first.result.current.settings.inputs.liqPivotLookback).toBe(14);
  expect(second.result.current.settings.inputs.liqPivotLookback).toBe(14);
  act(() =>
    second.result.current.update({
      visible: false,
      appearance: {
        ...second.result.current.settings.appearance,
        lines: { pdh: { lineColor: '#123456' } },
      },
    }),
  );
  expect(single.result.current.settings.visible).toBe(false);
  expect(first.result.current.settings.appearance.lines.pdh?.lineColor).toBe('#123456');
  single.unmount();
  first.unmount();
  second.unmount();
  const restored = renderHook(() => useIctSettings('single'));
  expect(restored.result.current.settings.inputs.liqPivotLookback).toBe(14);
  expect(restored.result.current.settings.visible).toBe(false);
});

it('uses the same legacy pane configuration regardless of which layout opens first', () => {
  localStorage.setItem(
    'opencharts:ict:demo-user:chart-2',
    JSON.stringify({ inputs: { liqPivotLookback: 22 } }),
  );
  localStorage.setItem(
    'opencharts:ict:demo-user:chart-1',
    JSON.stringify({ inputs: { liqPivotLookback: 11 } }),
  );
  const second = renderHook(() => useIctSettings('chart-2'));
  const single = renderHook(() => useIctSettings('single'));
  expect(second.result.current.settings.inputs.liqPivotLookback).toBe(11);
  expect(single.result.current.settings.inputs.liqPivotLookback).toBe(11);
  act(() => second.result.current.update({ visible: false }));
  expect(
    JSON.parse(localStorage.getItem('opencharts:ict:demo-user:single')!).inputs
      .liqPivotLookback,
  ).toBe(11);
  expect(
    JSON.parse(localStorage.getItem('opencharts:ict:demo-user:chart-2')!).inputs
      .liqPivotLookback,
  ).toBe(22);
});

it('loads and saves ICT appearance through a symbol preset without changing shared settings', () => {
  const sharedSettings = JSON.stringify({ inputs: { liqPivotLookback: 19 } });
  localStorage.setItem('opencharts:ict:demo-user:single', sharedSettings);
  createSymbolChartPreset({
    id: 'ict-profile',
    name: 'XAUUSD 1',
    symbol: 'XAUUSD',
    chartType: 'candles',
    indicators: ['ICT'],
    preferences: {},
  });

  const profile = renderHook(() => useIctSettings('preset:ict-profile'));
  expect(profile.result.current.settings.inputs.liqPivotLookback).toBe(19);
  act(() => profile.result.current.update({ visible: false }));

  expect(
    JSON.parse(getSymbolChartPresetIndicatorSetting('ict-profile', 'ICT')!).visible,
  ).toBe(false);
  expect(localStorage.getItem('opencharts:ict:demo-user:single')).toBe(sharedSettings);
});
