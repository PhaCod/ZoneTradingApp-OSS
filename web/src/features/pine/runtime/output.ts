import type { PineOutputs } from './types.ts';

/** True when a run produced anything visible: plots, shapes, candles, colours, drawings or trades. */
export function pineProducedOutput(outputs: PineOutputs | undefined): boolean {
  if (!outputs) {
    return false;
  }
  const drawings = (outputs.drawings ?? {}) as Record<string, unknown>;

  return (
    outputs.plots.some((plot) => plot.values.some((value) => Number.isFinite(value))) ||
    outputs.shapes.some((shape) => shape.on.some(Boolean)) ||
    outputs.candles.length > 0 ||
    outputs.bgcolors.some((entry) => entry.colors?.some(Boolean)) ||
    outputs.barcolors.some((entry) => entry.colors?.some(Boolean)) ||
    Object.values(drawings).some((list) => Array.isArray(list) && list.length > 0) ||
    (outputs.strategy?.trades.length ?? 0) > 0 ||
    // An entry that is still open at the last bar is a visible order, too.
    (outputs.strategy?.open?.length ?? 0) > 0
  );
}

/** Symbol currencies for FX, metals and crypto tickers when the host gives none. */
const QUOTES = ['USDT', 'USDC', 'USD', 'EUR', 'JPY', 'GBP', 'CHF', 'AUD', 'CAD', 'NZD'];

export function inferSymbolCurrencies(
  ticker: string,
): { basecurrency: string; currency: string } | null {
  const name = (ticker.split(':').at(-1) ?? '').toUpperCase();
  for (const quote of QUOTES) {
    const match = new RegExp(`^([A-Z]{3,4})${quote}(?:[^A-Z].*)?$`).exec(name);
    if (match) {
      return { basecurrency: match[1]!, currency: quote };
    }
  }

  return null;
}
