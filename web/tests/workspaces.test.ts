import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createLayout,
  changeLayout,
  decodeLayout,
  changePaneSymbol,
} from '../src/features/workspaces/model.ts';
import { createIndicator } from '../src/features/indicators/registry/index.ts';
import { oscillatorPlots } from '../src/features/chart/indicatorPlots.ts';
import {
  mergeHistory,
  rangeAfterHistory,
} from '../src/features/market-data/mergeCandles.ts';
import type { Candle } from '../src/shared/types/market.ts';

test('bubble chart and independent native-study instances survive layout/template decoding', () => {
  const layout = createLayout();
  layout.panes[0]!.chartType = 'bubble';
  layout.panes[0]!.indicators = [
    'zonetrading.volume-watch',
    'zonetrading.trendline-architect',
    'ict.market-structure',
  ].map(createIndicator);
  layout.panes[0]!.indicators[1]!.inputs.pivotLength = 12;
  const decoded = decodeLayout(JSON.parse(JSON.stringify(layout)));
  assert.equal(decoded?.panes[0]?.chartType, 'bubble');
  assert.equal(decoded?.panes[0]?.indicators.length, 3);
  assert.equal(decoded?.panes[0]?.indicators[1]?.inputs.pivotLength, 12);
  assert.equal(decoded?.panes[0]?.indicators[2]?.inputs.pivotLength, 3);
});

const bars: Candle[] = Array.from({ length: 60 }, (_, i) => ({
  time: 1000 + i * 60,
  open: 100,
  high: 105,
  low: 95,
  close: 100 + Math.sin(i) * 4,
  volume: 100,
}));

test('layout roundtrip retains independent indicator instances and future extension data', () => {
  const layout = changeLayout(createLayout(), '2-columns');
  const first = createIndicator('builtin.rsi');
  const second = createIndicator('builtin.rsi');
  second.inputs.period = 30;
  layout.panes[0]!.indicators = [
    first,
    second,
    {
      id: 'future',
      definitionId: 'custom.future',
      version: 7,
      enabled: true,
      inputs: { nested: { levels: [1, 3, 8] } },
      style: {},
      extensions: { future: true },
    },
  ];
  const decoded = decodeLayout(JSON.parse(JSON.stringify(layout)))!;
  assert.deepEqual(decoded, layout);
  const plots = oscillatorPlots(bars, decoded.panes[0]!.indicators);
  assert.equal(plots.length, 2);
  assert.notEqual(plots[0]!.plots[0]!.id, plots[1]!.plots[0]!.id);
  assert.notEqual(plots[0]!.plots[0]!.points.length, plots[1]!.plots[0]!.points.length);
  const single = changeLayout(decoded, '1');
  assert.equal(changeLayout(single, '2-columns').panes[1]!.id, layout.panes[1]!.id);
});

test('switching symbols isolates drawings and restores them without sharing viewport', () => {
  const pane = createLayout().panes[0]!;
  const drawing = {
    id: 'line',
    type: 'horizontal',
    color: '#aabbcc',
    price: 100,
  } as const;
  pane.drawings = [drawing];
  pane.viewport = { from: 1000, to: 3000 };
  const switched = changePaneSymbol(pane, 'EURUSD');
  assert.deepEqual(switched.drawings, []);
  assert.equal(switched.viewport, null);
  assert.deepEqual(changePaneSymbol(switched, 'XAUUSD').drawings, [drawing]);
});

test('history prepends preserve realtime overlap and the visible time anchor', () => {
  const current = bars.slice(30);
  const historical = bars.slice(0, 35).map((bar) => ({ ...bar, close: 50 }));
  const merged = mergeHistory(current, historical);
  assert.equal(merged.length, 60);
  assert.equal(merged[30], current[0]);
  const shifted = rangeAfterHistory(current, merged, { from: 3.25, to: 20.25 })!;
  assert.equal(shifted.from, 33.25);
  assert.equal(merged[Math.floor(shifted.to)]!.time, current[20]!.time);
});
