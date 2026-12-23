import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importLegacyTemplate } from '../src/features/legacy-import/template.ts';
import { importLegacyAnalysis } from '../src/features/legacy-import/analysis.ts';
import { decodeLayout } from '../src/features/workspaces/model.ts';
import { legacyAnalysis, legacyDrawing, legacyTemplate } from './fixtures/legacy.ts';

test('legacy templates retain multi-chart state, independent indicator inputs and source metadata', () => {
  const snapshot = structuredClone(legacyTemplate);
  const result = importLegacyTemplate(legacyTemplate, {
    symbol: 'BTCUSD',
    timeframe: '5m',
  })!;
  assert.equal(result.layout.arrangement, '2-columns');
  assert.equal(result.layout.activePaneId, result.layout.panes[1]!.id);
  assert.deepEqual(
    result.layout.panes.map((pane) => [pane.symbol, pane.timeframe, pane.chartType]),
    [
      ['XAUUSD', '15m', 'candles'],
      ['EURUSD', '1h', 'line'],
    ],
  );
  const pane = result.layout.panes[0]!;
  assert.equal(pane.indicators[0]!.definitionId, 'builtin.rsi');
  assert.equal(pane.indicators[0]!.inputs.period, 30);
  assert.equal(pane.indicators[1]!.definitionId, 'legacy.SMC_FUSION');
  assert.deepEqual(pane.drawings, [legacyDrawing]);
  assert.equal(pane.settings.showAskLine, true);
  assert.ok(!('background' in pane.settings));
  assert.ok(result.notices.includes('legacyGlobalColors'));
  assert.ok(result.notices.includes('legacyUnknownIndicators'));
  assert.deepEqual(result.layout.extensions!.legacyImport, {
    kind: 'template',
    source: legacyTemplate,
    notices: result.notices,
  });
  assert.deepEqual(
    decodeLayout(JSON.parse(JSON.stringify(result.layout))),
    result.layout,
  );
  assert.deepEqual(legacyTemplate, snapshot);
});

test('legacy analysis becomes an independent chart with the saved viewport and drawings', () => {
  const result = importLegacyAnalysis(legacyAnalysis)!;
  assert.equal(result.name, 'Gold levels');
  assert.deepEqual(result.layout.panes[0]!.viewport, {
    from: 1795180000,
    to: 1795200000,
  });
  assert.deepEqual(result.layout.panes[0]!.drawings, [legacyDrawing]);
  assert.equal(result.layout.panes[0]!.timeframe, '15m');
  assert.notEqual(
    result.layout.panes[0]!.id,
    importLegacyAnalysis(legacyAnalysis)!.layout.panes[0]!.id,
  );
});

test('unsupported drawing/chart types are retained in the source with explicit notices', () => {
  const analysis = {
    ...legacyAnalysis,
    drawings: [
      ...legacyAnalysis.drawings,
      { ...legacyDrawing, id: 'future', type: 'future-tool' },
    ],
  };
  const result = importLegacyAnalysis(analysis)!;
  assert.equal(result.layout.panes[0]!.drawings.length, 1);
  assert.deepEqual(result.notices, ['legacyUnsupportedDrawings']);
  const template = structuredClone(legacyTemplate);
  const state = JSON.parse(template.panels[0]!.workspace['multi-chart-workspace']);
  state.slots[0].chartType = 'footprint';
  template.panels[0]!.workspace['multi-chart-workspace'] = JSON.stringify(state);
  const converted = importLegacyTemplate(template, {
    symbol: 'BTCUSD',
    timeframe: '5m',
  })!;
  assert.equal(converted.layout.panes[0]!.chartType, 'candles');
  assert.ok(converted.notices.includes('legacyUnsupportedView'));
});

test('older content uses current context only when missing and rejects malformed documents', () => {
  const value = {
    name: 'Old',
    layoutType: 'SINGLE',
    panels: [{ version: 1, prefs: {}, indicators: ['SMA'], plugins: [] }],
  };
  const result = importLegacyTemplate(value, { symbol: 'EURUSD', timeframe: '4h' })!;
  assert.equal(result.layout.panes[0]!.symbol, 'EURUSD');
  assert.equal(result.layout.panes[0]!.timeframe, '4h');
  assert.ok(result.notices.includes('legacyFallbackContext'));
  const alias = importLegacyTemplate(
    { ...value, panels: [{ ...value.panels[0], workspace: { 'chart-layout': '2' } }] },
    { symbol: 'XAUUSD', timeframe: '15m' },
  )!;
  assert.equal(alias.layout.arrangement, '2-columns');
  assert.equal(alias.layout.panes.length, 2);
  assert.equal(
    importLegacyTemplate(
      { ...value, panels: [{}] },
      { symbol: 'XAUUSD', timeframe: '15m' },
    ),
    null,
  );
  assert.equal(importLegacyAnalysis({ ...legacyAnalysis, timeframe: '13days' }), null);
});
