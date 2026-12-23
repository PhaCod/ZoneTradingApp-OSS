export interface BollingerPoint {
  middle: number;
  upper: number;
  lower: number;
}

/** One Bollinger point for the window ending at `end` (inclusive), or null if short. */
export function bollingerAt(
  closes: readonly number[],
  end: number,
  period = 20,
  multiplier = 2,
): BollingerPoint | null {
  const length = Math.max(1, Math.floor(period));
  if (end < length - 1 || end >= closes.length) {
    return null;
  }
  let sum = 0;
  for (let index = end - length + 1; index <= end; index += 1) {
    sum += closes[index]!;
  }
  const mean = sum / length;
  let squares = 0;
  for (let index = end - length + 1; index <= end; index += 1) {
    const diff = closes[index]! - mean;
    squares += diff * diff;
  }
  // Population deviation, as in the classic Bollinger definition and Pine's ta.stdev.
  const deviation = Math.sqrt(squares / length);

  return {
    middle: mean,
    upper: mean + multiplier * deviation,
    lower: mean - multiplier * deviation,
  };
}

/**
 * Bollinger Bands (SMA ± k standard deviations). Indices before the first full
 * window are null. Two-pass per window keeps large prices numerically exact.
 */
export function computeBollingerBands(
  closes: readonly number[],
  period = 20,
  multiplier = 2,
): Array<BollingerPoint | null> {
  return closes.map((_, index) => bollingerAt(closes, index, period, multiplier));
}
