import type { DrawingLine } from '../constants.ts';

export const ANCHOR_KEYS = [
  ['time', 'price'],
  ['time2', 'price2'],
  ['time3', 'price3'],
] as const;

export type AnchorTimeKey = (typeof ANCHOR_KEYS)[number][0];
export type AnchorPriceKey = (typeof ANCHOR_KEYS)[number][1];

/** Unix seconds → value for a local `datetime-local` input (seconds precision). */
export function localDateTime(time: number | undefined): string {
  if (time == null || !Number.isFinite(time)) {
    return '';
  }
  const date = new Date(time * 1000);
  if (!Number.isFinite(date.getTime())) {
    return '';
  }

  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 19);
}

/** `datetime-local` value → unix seconds, or null when incomplete/invalid. */
export function parseLocalDateTime(value: string): number | null {
  if (!value) {
    return null;
  }
  const time = new Date(value).getTime() / 1000;

  return Number.isFinite(time) ? Math.round(time) : null;
}

/**
 * Move one anchor's time. The candle attachment captured while drawing belongs
 * to the old bar, so it is dropped for that anchor only.
 */
export function anchorTimePatch(
  drawing: DrawingLine,
  key: AnchorTimeKey,
  time: number,
): Partial<DrawingLine> {
  const anchors = { ...drawing.candleAnchors };
  delete anchors[key];

  return {
    [key]: time,
    candleAnchors: Object.keys(anchors).length ? anchors : undefined,
  };
}

/** Moving a price likewise detaches that anchor from its captured candle. */
export function anchorPricePatch(
  drawing: DrawingLine,
  key: AnchorPriceKey,
  price: number,
): Partial<DrawingLine> {
  const timeKey = ANCHOR_KEYS.find(([, priceKey]) => priceKey === key)![0];
  const anchors = { ...drawing.candleAnchors };
  delete anchors[timeKey];

  return {
    [key]: price,
    candleAnchors: Object.keys(anchors).length ? anchors : undefined,
  };
}
