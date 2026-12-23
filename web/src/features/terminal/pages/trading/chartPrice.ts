import type { AutoscaleInfo } from 'lightweight-charts';

export type ChartQuote = { bid: number; ask: number; timestamp: number };

export function includeCurrentPriceInScale(
  info: AutoscaleInfo | null,
  price: number | null,
): AutoscaleInfo | null {
  if (!info || price == null) {
    return info;
  }

  return {
    ...info,
    priceRange: {
      minValue: Math.min(info.priceRange.minValue, price),
      maxValue: Math.max(info.priceRange.maxValue, price),
    },
  };
}

export function isValidChartQuote(tick: ChartQuote | undefined): tick is ChartQuote {
  return (
    tick != null &&
    Number.isFinite(tick.bid) &&
    Number.isFinite(tick.ask) &&
    tick.bid > 0 &&
    tick.ask > 0 &&
    Number.isFinite(tick.timestamp) &&
    tick.timestamp > 0
  );
}

/** Match the broker's Bid-based candles; spread remains an optional Ask overlay. */
export function resolveChartPrice(
  tick: ChartQuote | undefined,
  close: number | undefined,
  isReplaying: boolean,
  candleOpenSeconds?: number,
): number | null {
  if (!isReplaying && isValidChartQuote(tick)) {
    const timestampMs = tick.timestamp > 1e12 ? tick.timestamp : tick.timestamp * 1_000;
    if (candleOpenSeconds == null || timestampMs >= candleOpenSeconds * 1_000) {
      return tick.bid;
    }
  }

  return close != null && Number.isFinite(close) && close > 0 ? close : null;
}
