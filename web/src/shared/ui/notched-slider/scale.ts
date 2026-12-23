/** Track units between two neighbouring notches. */
export const NOTCH_SPAN = 100;
/** Track units around a notch that snap onto it while dragging. */
export const NOTCH_MAGNET = 4;

const decimals = (step: number) => {
  const text = String(step);
  const at = text.indexOf('.');

  return at < 0 ? 0 : text.length - at - 1;
};

/** Notches in increasing order without duplicates. */
export function cleanNotches(notches: readonly number[]): number[] {
  return [...new Set(notches.filter(Number.isFinite))].sort((a, b) => a - b);
}

/**
 * Track position of a value: notches are evenly spaced, values between two
 * notches are interpolated linearly (so small values keep room on the track).
 */
export function notchPosition(notches: readonly number[], value: number): number {
  const last = notches.length - 1;
  if (last < 1 || !Number.isFinite(value) || value <= notches[0]!) {
    return 0;
  }
  if (value >= notches[last]!) {
    return last * NOTCH_SPAN;
  }
  let index = 0;
  while (value > notches[index + 1]!) {
    index += 1;
  }
  const from = notches[index]!;
  const to = notches[index + 1]!;

  return (index + (value - from) / (to - from)) * NOTCH_SPAN;
}

/** Value at a track position, snapped to `step` (and onto a notch near it). */
export function notchValue(
  notches: readonly number[],
  position: number,
  step = 0,
): number {
  const last = notches.length - 1;
  if (last < 1) {
    return notches[0] ?? 0;
  }
  const clamped = Math.min(last * NOTCH_SPAN, Math.max(0, position));
  const nearest = Math.round(clamped / NOTCH_SPAN);
  if (Math.abs(clamped - nearest * NOTCH_SPAN) <= NOTCH_MAGNET) {
    return notches[nearest]!;
  }
  const index = Math.min(last - 1, Math.floor(clamped / NOTCH_SPAN));
  const from = notches[index]!;
  const to = notches[index + 1]!;
  let value = from + ((clamped - index * NOTCH_SPAN) / NOTCH_SPAN) * (to - from);
  if (step > 0) {
    value = Number((Math.round(value / step) * step).toFixed(decimals(step) + 2));
  }

  return Math.min(notches[last]!, Math.max(notches[0]!, value));
}
