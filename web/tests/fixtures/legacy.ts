export const legacyDrawing = {
  id: 'trend-1',
  type: 'horizontal',
  price: 2600,
  color: '#ff8800',
  width: 2,
};

export const legacyTemplate = {
  id: 'old-template',
  name: 'Saved research',
  layoutType: 'SINGLE',
  isDefault: false,
  panels: [
    {
      version: 2,
      prefs: {
        showGrid: true,
        showBidLine: false,
        showAskLine: true,
        candleUpColor: '#112233',
        colorBackground: '#ffffff',
      },
      indicators: ['RSI', 'SMC_FUSION'],
      plugins: ['future-plugin'],
      workspace: {
        'chart-layout': '2-columns',
        'multi-chart-workspace': JSON.stringify({
          activeSlotId: 'second',
          slots: [
            {
              id: 'first',
              symbol: 'XAUUSD',
              timeframe: '15m',
              chartType: 'candles',
              indicators: ['RSI', 'SMC_FUSION'],
            },
            {
              id: 'second',
              symbol: 'EURUSD',
              timeframe: '1h',
              chartType: 'line',
              indicators: ['EMA'],
            },
          ],
        }),
        'oc_drawings:old-owner:XAUUSD': JSON.stringify([legacyDrawing]),
        'opencharts:indicator:RSI:old-owner:XAUUSD:15m': JSON.stringify({ period: 30 }),
        'opencharts:indicator:SMC_FUSION:old-owner:XAUUSD:15m': JSON.stringify({
          futureSetting: { enabled: true },
        }),
      },
    },
  ],
  updatedAt: '2026-11-20T12:00:00Z',
};

export const legacyAnalysis = {
  id: 'analysis-1',
  name: 'Gold levels',
  symbol: 'XAUUSD',
  timeframe: '15m',
  drawings: [legacyDrawing],
  viewport: { start: 1795180000, end: 1795200000 },
  drawingCount: 1,
};
