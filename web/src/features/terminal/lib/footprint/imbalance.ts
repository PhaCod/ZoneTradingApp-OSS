import type { FootprintRow } from './model.ts';

export type FootprintImbalances = {
  buy: boolean[];
  sell: boolean[];
  stackedBuy: boolean[];
  stackedSell: boolean[];
};

/** Diagonal imbalances: ask volume at a level against bid volume one level below,
 * and bid volume against ask volume one level above. Stacked runs need adjacent
 * levels with the same side flagged at least `stacked` times (0 disables). */
export function footprintImbalances(
  rows: readonly FootprintRow[],
  step: number,
  ratioPercent = 300,
  stacked = 0,
): FootprintImbalances {
  const ratio = Math.max(1, ratioPercent / 100);
  const keys = rows.map((row) => Math.round(row.price / step));
  const byKey = new Map(keys.map((key, i) => [key, rows[i]!]));
  const buy = rows.map((row, i) => {
    const sellBelow = byKey.get(keys[i]! - 1)?.sell ?? 0;

    return sellBelow > 0 && row.buy >= sellBelow * ratio;
  });
  const sell = rows.map((row, i) => {
    const buyAbove = byKey.get(keys[i]! + 1)?.buy ?? 0;

    return buyAbove > 0 && row.sell >= buyAbove * ratio;
  });
  const runs = (flags: boolean[]) => {
    const marked = flags.map(() => false);
    if (stacked < 2) {
      return marked;
    }
    let start = -1;
    for (let i = 0; i <= flags.length; i++) {
      const continues =
        i < flags.length && flags[i] && (start < 0 || keys[i]! - keys[i - 1]! === 1);
      if (continues) {
        if (start < 0) {
          start = i;
        }
        continue;
      }
      if (start >= 0 && i - start >= stacked) {
        marked.fill(true, start, i);
      }
      start = i < flags.length && flags[i] ? i : -1;
    }

    return marked;
  };

  return { buy, sell, stackedBuy: runs(buy), stackedSell: runs(sell) };
}
