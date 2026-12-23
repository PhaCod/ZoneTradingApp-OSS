export type FootprintRow = { price: number; sell: number; buy: number; neutral: number };
export type FootprintSource = 'trades' | 'quote-ticks' | 'empty';
export type FootprintBlock = {
  from: number;
  to: number;
  step: number;
  source: FootprintSource;
  count: number;
  rows: FootprintRow[];
};
export type FootprintProfile = FootprintBlock & { time: number };
export function quoteTickFootprint(
  ticks: { timeMs: number; bid: number; ask: number }[],
  step: number,
  from: number,
  to: number,
): FootprintBlock {
  const levels = new Map<number, FootprintRow>();
  let previous = 0;
  let side = 0;
  let count = 0;
  for (const tick of ticks) {
    if (tick.timeMs >= to || !Number.isFinite(tick.bid) || tick.bid <= 0) {
      continue;
    }
    const price =
      Number.isFinite(tick.ask) && tick.ask >= tick.bid
        ? (tick.bid + tick.ask) / 2
        : tick.bid;
    side = previous ? (price > previous ? 1 : price < previous ? -1 : side) : 0;
    previous = price;
    if (tick.timeMs < from) {
      continue;
    }
    const index = Math.round(tick.bid / step);
    const row = levels.get(index) ?? {
      price: Number((index * step).toPrecision(12)),
      sell: 0,
      buy: 0,
      neutral: 0,
    };
    if (side > 0) {
      row.buy++;
    } else if (side < 0) {
      row.sell++;
    } else {
      row.neutral++;
    }
    levels.set(index, row);
    count++;
  }

  return {
    from,
    to,
    step,
    count,
    source: count ? 'quote-ticks' : 'empty',
    rows: [...levels.values()].sort((a, b) => a.price - b.price),
  };
}

export function parseFootprintBlock(raw: unknown): FootprintBlock {
  const value = raw as FootprintBlock;
  if (
    !value ||
    !['trades', 'quote-ticks', 'empty'].includes(value.source) ||
    !Array.isArray(value.rows) ||
    ![value.from, value.to, value.step, value.count].every(Number.isFinite) ||
    value.step <= 0 ||
    value.rows.some(
      (row) =>
        ![row.price, row.sell, row.buy, row.neutral].every(Number.isFinite) ||
        row.price <= 0 ||
        Math.min(row.sell, row.buy, row.neutral) < 0,
    )
  ) {
    throw new Error('Invalid footprint data');
  }

  return value;
}
export function mergeFootprintBlocks(
  time: number,
  blocks: FootprintBlock[],
): FootprintProfile {
  // A bar commonly consists of a single block. Share its immutable levels
  // instead of retaining a second complete price map in the query cache.
  if (blocks.length === 1) {
    return { ...blocks[0]!, time };
  }
  const source = blocks.some((b) => b.source === 'trades')
    ? 'trades'
    : blocks.some((b) => b.source === 'quote-ticks')
      ? 'quote-ticks'
      : 'empty';
  const rows = new Map<number, FootprintRow>();
  let count = 0;
  const step = blocks[0]?.step ?? 1;
  for (const block of blocks) {
    // Executed volume and quote counts have different units. Never add them.
    if (block.source !== source) {
      continue;
    }
    count += block.count;
    for (const row of block.rows) {
      const index = Math.round(row.price / step);
      const old = rows.get(index);
      if (old) {
        old.sell += row.sell;
        old.buy += row.buy;
        old.neutral += row.neutral;
      } else {
        rows.set(index, { ...row });
      }
    }
  }

  return {
    time,
    from: blocks[0]?.from ?? time * 1000,
    to: blocks.at(-1)?.to ?? time * 1000,
    step,
    source,
    count,
    rows: [...rows.values()].sort((a, b) => a.price - b.price),
  };
}
export function footprintRows(rows: FootprintRow[], step: number): FootprintRow[] {
  const levels = new Map<number, FootprintRow>();
  for (const row of rows) {
    const index = Math.floor(row.price / step + 1e-7);
    const old = levels.get(index);
    if (old) {
      old.sell += row.sell;
      old.buy += row.buy;
      old.neutral += row.neutral;
    } else {
      levels.set(index, { ...row, price: Number((index * step).toPrecision(12)) });
    }
  }

  return [...levels.values()].sort((a, b) => a.price - b.price);
}
export function footprintStep(
  tickSize: number,
  pixelsPerPrice: number,
  rowTicks = 0,
): number {
  if (rowTicks > 0) {
    return tickSize * Math.max(1, Math.round(rowTicks));
  }
  const ticks = Math.max(1, 14 / Math.max(1e-10, pixelsPerPrice) / tickSize);
  const power = 10 ** Math.floor(Math.log10(ticks));
  const factor = [1, 2, 5, 10].find((n) => n * power >= ticks) ?? 10;

  return Number((factor * power * tickSize).toPrecision(12));
}
/** Manual grouping is a minimum; coarsen to whole multiples at tight zoom so
 * text is retained rather than hidden or painted over neighbouring rows.
 */
export function readableFootprintStep(
  tickSize: number,
  pixelsPerPrice: number,
  rowTicks = 0,
) {
  const automatic = footprintStep(tickSize, pixelsPerPrice);
  if (rowTicks <= 0) {
    return automatic;
  }
  const manual = footprintStep(tickSize, pixelsPerPrice, rowTicks);

  return Number(
    (manual * Math.max(1, Math.ceil(automatic / manual - 1e-8))).toPrecision(12),
  );
}
export function footprintNumber(value: number): string {
  const absolute = Math.abs(value);
  if (absolute >= 1e6) {
    return `${Number((value / 1e6).toFixed(1))}M`;
  }
  if (absolute >= 1e3) {
    return `${Number((value / 1e3).toFixed(1))}k`;
  }

  return String(Number(value.toFixed(2)));
}
/** Compact signed delta, e.g. +4.7k / -109k / +1.2M. */
export function footprintSigned(value: number): string {
  return `${value > 0 ? '+' : ''}${footprintNumber(value)}`;
}
export function footprintSummary(rows: FootprintRow[]) {
  let sell = 0;
  let buy = 0;
  let neutral = 0;
  let poc = -1;
  let maximum = 0;
  rows.forEach((row, i) => {
    sell += row.sell;
    buy += row.buy;
    neutral += row.neutral;
    const volume = row.sell + row.buy + row.neutral;
    if (volume > maximum) {
      maximum = volume;
      poc = i;
    }
  });

  return {
    sell,
    buy,
    neutral,
    total: sell + buy + neutral,
    delta: buy - sell,
    poc,
    maximum,
  };
}
