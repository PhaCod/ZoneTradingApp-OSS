import { useState } from 'react';
import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { createLayout, changeLayout } from '../../../src/features/workspaces/model.ts';
import { TerminalIndicatorContext } from '../../../src/features/terminal/integration/IndicatorContext.tsx';
import { useOverlayIndicatorSettings } from '../../../src/features/terminal/hooks/useOverlayIndicatorSettings.ts';
import { useIctSettings } from '../../../src/features/terminal/hooks/useIctSettings.ts';
import {
  mergeTerminalIndicators,
  prepareTerminalSnapshot,
  projectTerminalLayout,
} from '../../../src/features/terminal/integration/layout.ts';
import { createIndicator } from '../../../src/features/indicators/registry/index.ts';
import {
  initializeTerminalStorage,
  terminalSnapshot,
} from '../../../src/features/terminal/integration/storage.ts';
import { setPaneIndicatorOverride } from '../../../src/features/terminal/integration/paneIndicatorOverrides.ts';

it('edits advanced indicator settings independently in each chart instance', () => {
  const initial = changeLayout(createLayout(), '2-columns');
  const first = initial.panes[0]!;
  const second = initial.panes[1]!;
  first.indicators = mergeTerminalIndicators([], ['ICT_HTF', 'ICT']);
  second.indicators = mergeTerminalIndicators([], ['ICT_HTF', 'ICT']);

  function Wrapper({ children }: { children: ReactNode }) {
    const [layout, setLayout] = useState(initial);

    return (
      <TerminalIndicatorContext.Provider
        value={{
          layout,
          onChange: (id, indicators) =>
            setLayout((current) => ({
              ...current,
              panes: current.panes.map((pane) =>
                pane.id === id ? { ...pane, indicators } : pane,
              ),
            })),
        }}
      >
        {children}
      </TerminalIndicatorContext.Provider>
    );
  }

  const hook = renderHook(
    () => ({
      first: useOverlayIndicatorSettings('ICT_HTF', `pane:${first.id}`),
      second: useOverlayIndicatorSettings('ICT_HTF', `pane:${second.id}`),
      ict: useIctSettings(`pane:${first.id}`),
    }),
    { wrapper: Wrapper },
  );
  const original = hook.result.current.second.values.num_htf1;
  act(() => hook.result.current.first.update({ num_htf1: 8 }));
  expect(hook.result.current.first.values.num_htf1).toBe(8);
  expect(hook.result.current.second.values.num_htf1).toBe(original);
  act(() => hook.result.current.ict.update({ visible: false }));
  expect(hook.result.current.ict.settings.visible).toBe(false);
  expect(hook.result.current.first.values.num_htf1).toBe(8);
});

it('retains hidden chart instance inputs when reducing and restoring a multi-chart layout', () => {
  const initial = changeLayout(createLayout(), '2-columns');
  const instance = createIndicator('builtin.rsi');
  instance.inputs.period = 37;
  initial.panes[1]!.indicators = [instance];
  const snapshot = prepareTerminalSnapshot(initial, 'guest');
  const single = projectTerminalLayout(initial, snapshot, 'guest', {
    symbol: initial.panes[0]!.symbol,
    timeframe: '15m',
    chartType: 'candles',
    indicators: [],
    arrangement: '1',
  });
  expect(single.panes).toHaveLength(1);
  const restored = projectTerminalLayout(
    single,
    prepareTerminalSnapshot(single, 'guest'),
    'guest',
    {
      symbol: single.panes[0]!.symbol,
      timeframe: '15m',
      chartType: 'candles',
      indicators: [],
      arrangement: '2-columns',
    },
  );
  expect(restored.panes).toHaveLength(2);
  expect(restored.panes[1]!.indicators[0]).toMatchObject({
    id: instance.id,
    inputs: { period: 37 },
    enabled: true,
  });
});

it('does not reconstruct a deleted HTF instance from stale multi-chart flags', () => {
  const layout = changeLayout(createLayout(), '2-columns');
  for (const pane of layout.panes) {
    pane.indicators = mergeTerminalIndicators([], ['ICT_HTF']);
  }
  initializeTerminalStorage('test-removal', prepareTerminalSnapshot(layout, 'guest'));
  const first = layout.panes[0]!;
  const second = layout.panes[1]!;
  const retainedId = second.indicators[0]!.id;
  first.indicators = [];
  setPaneIndicatorOverride(first.id, first.symbol, first.timeframe, []);
  const next = projectTerminalLayout(layout, terminalSnapshot(), 'guest', {
    symbol: first.symbol,
    timeframe: first.timeframe,
    chartType: first.chartType,
    arrangement: '2-columns',
    indicators: ['ICT_HTF'],
  });
  expect(next.panes[0]!.indicators).toEqual([]);
  expect(next.panes[1]!.indicators[0]).toMatchObject({ id: retainedId, enabled: true });
  const restored = projectTerminalLayout(
    next,
    prepareTerminalSnapshot(next, 'guest'),
    'guest',
    {
      symbol: first.symbol,
      timeframe: first.timeframe,
      chartType: first.chartType,
      arrangement: '2-columns',
      indicators: ['ICT_HTF'],
    },
  );
  expect(restored.panes[0]!.indicators).toEqual([]);
  expect(restored.panes[1]!.indicators[0]!.id).toBe(retainedId);
});
