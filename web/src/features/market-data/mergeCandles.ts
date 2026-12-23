import type { Candle } from '../../shared/types/market.ts';

/** Linear merge; preserve existing objects and newest realtime values on overlap. */
export function mergeHistory(
  before: readonly Candle[],
  incoming: readonly Candle[],
): Candle[] {
  const result: Candle[] = [];
  let left = 0;
  let right = 0;
  while (left < before.length || right < incoming.length) {
    const a = before[left];
    const b = incoming[right];
    if (!a || (b && b.time < a.time)) {
      result.push(b!);
      right++;
    } else if (!b || a.time < b.time) {
      result.push(a);
      left++;
    } else {
      result.push(a);
      left++;
      right++;
    }
  }

  return result;
}

/** Anchor the visible right-hand bar, including insertions inside the viewport. */
export function rangeAfterHistory(
  before: readonly Candle[],
  after: readonly Candle[],
  range: { from: number; to: number } | null,
) {
  if (!range || !before.length) {
    return range;
  }
  const index = Math.max(0, Math.min(before.length - 1, Math.floor(range.to)));
  const time = before[index]!.time;
  let low = 0;
  let high = after.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (after[middle]!.time < time) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  const shift = after[low]?.time === time ? low - index : 0;

  return { from: range.from + shift, to: range.to + shift };
}
