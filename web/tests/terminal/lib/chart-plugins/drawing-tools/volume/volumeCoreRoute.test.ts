import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVolumeIntrabarProvider } from '../../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/volume-intrabar.ts';
import { resetMarketRoutesForTests } from '../../../../../../src/features/market-data/marketRoutes.ts';
import { loadIctBars } from '../../../../../../src/features/terminal/pages/trading/useIctSecurity.ts';

/**
 * End-to-end data path against a stub of Core's /api/market/candles route.
 * The stub mirrors BE/market_data/routes.py + binance_provider.get_candles:
 * unix-second `time`, ISO `timestamp`, strict [from, to) in milliseconds, at
 * most 1000 klines from `startTime`, and a `source:CODE` symbol id.
 */
const KLINE_LIMIT = 1000;

function coreCandles(url: URL) {
  const timeframe = url.searchParams.get('timeframe')!;
  const seconds = { '1m': 60, '5m': 300, '1h': 3600 }[timeframe]!;
  const from = Number(url.searchParams.get('from'));
  const to = Number(url.searchParams.get('to'));
  const limit = Math.min(KLINE_LIMIT, Number(url.searchParams.get('limit')));
  const candles = [];
  for (let ms = Math.ceil(from / (seconds * 1000)) * seconds * 1000; ms < to;) {
    const time = ms / 1000;
    candles.push({
      time,
      timestamp: new Date(ms).toISOString(),
      open: 100,
      high: 101,
      low: 99,
      close: 100.5,
      volume: 3,
    });
    ms += seconds * 1000;
    if (candles.length >= limit) {
      break;
    }
  }

  return { symbol: 'binance:BTCUSDT', timeframe, candles, source: 'binance' };
}

describe('volume profile lower-timeframe data via Core candles', () => {
  const requests: URL[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    resetMarketRoutesForTests();
    requests.length = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = new URL(input, 'http://localhost');
        requests.push(url);

        return new Response(JSON.stringify(coreCandles(url)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('sends a strict ms range for an encoded provider id and parses seconds', async () => {
    const bars = await loadIctBars('binance:BTCUSDT', 60, 1_700_000_040, 1_700_000_400);
    const url = requests[0]!;
    // Starlette decodes %3A before matching `{symbol_id:path}`.
    expect(url.pathname).toBe('/api/market/candles/binance%3ABTCUSDT');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      timeframe: '1m',
      limit: '7',
      strict: 'true',
      from: '1700000040000',
      to: '1700000400000',
    });
    expect(bars.map((bar) => bar.time)).toEqual([
      1_700_000_040, 1_700_000_100, 1_700_000_160, 1_700_000_220, 1_700_000_280,
      1_700_000_340,
    ]);
  });

  it('assembles a 2500-bar minute profile across capped pages', async () => {
    const provider = createVolumeIntrabarProvider({
      load: (symbol, seconds, from, to, signal) =>
        loadIctBars(symbol, seconds, from, to, signal),
      getSymbol: () => 'binance:BTCUSDT',
      getCursor: () => null,
      debounceMs: 10,
    });
    const from = 1_700_000_040;
    const to = from + 2500 * 60;
    provider.get(60, from, to, 'vp');
    for (let i = 0; i < 10 && provider.get(60, from, to, 'vp').status !== 'ready'; i++) {
      await vi.advanceTimersByTimeAsync(20);
    }
    const data = provider.get(60, from, to, 'vp');
    expect(data.status).toBe('ready');
    expect(data.bars).toHaveLength(2500);
    expect(requests).toHaveLength(3);
    provider.dispose();
  });

  it('aggregates non-native timeframes from the native backend timeframe', async () => {
    const bars = await loadIctBars('binance:BTCUSDT', 120, 1_700_000_040, 1_700_000_520);
    expect(requests[0]!.searchParams.get('timeframe')).toBe('1m');
    expect(bars.every((bar) => bar.time % 120 === 0)).toBe(true);
    expect(bars[0]!.volume).toBe(6);
  });
});
