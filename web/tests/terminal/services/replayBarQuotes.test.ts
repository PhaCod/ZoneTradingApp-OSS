import { describe, expect, it } from 'vitest';
import { barQuotes } from '../../../src/features/terminal/services/replayBarQuotes.ts';

const bar = (open: number, close: number) => ({
  time: 1_700_000_100,
  open,
  high: 110,
  low: 90,
  close,
  volume: 1,
});

describe('M1 bar quotes before tick history', () => {
  it('follows the 1 minute OHLC path toward the nearer extreme first', () => {
    expect(barQuotes(bar(100, 105)).map((quote) => quote.bid)).toEqual([
      100, 90, 110, 105,
    ]);
    expect(barQuotes(bar(100, 95)).map((quote) => quote.bid)).toEqual([100, 110, 90, 95]);
  });

  it('keeps quotes inside their minute, in order, without spread', () => {
    const quotes = barQuotes(bar(100, 105));
    expect(quotes.map((quote) => quote.timeMs - 1_700_000_100_000)).toEqual([
      0, 15_000, 30_000, 59_999,
    ]);
    expect(quotes.every((quote) => quote.ask === quote.bid && quote.fromBar)).toBe(true);
  });
});
