import type { GuideRect, GuideTourProps } from './types.ts';

const CARD_WIDTH = 400;
/** Room kept for the card when placing it above or below a control. */
const CARD_HEIGHT = 210;
const CARD_GAP = 10;
const EDGE = 12;

export const sameRect = (a: GuideRect | null, b: GuideRect | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    Math.round(a.left) === Math.round(b.left) &&
    Math.round(a.top) === Math.round(b.top) &&
    Math.round(a.width) === Math.round(b.width) &&
    Math.round(a.height) === Math.round(b.height));

/** The scope's box in the window (the window itself for 'window'). */
export function scopeBox(scope: GuideTourProps['scope']): GuideRect {
  if (scope === 'window') {
    return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  }
  const box = scope.getBoundingClientRect();

  return { left: box.left, top: box.top, width: box.width, height: box.height };
}

/** `element`'s box relative to the scope, or null when it is not on screen. */
export function targetRect(element: HTMLElement | null | undefined, origin: GuideRect) {
  const box = element?.getBoundingClientRect();

  return box && (box.width || box.height)
    ? {
        left: box.left - origin.left,
        top: box.top - origin.top,
        width: box.width,
        height: box.height,
      }
    : null;
}

/**
 * Where the card goes inside the scope: below the highlighted control (above
 * it when there is no room), else centred on the anchor box (or the scope).
 * Every box is relative to the scope.
 */
export function placeCard(
  bounds: GuideRect,
  rect: GuideRect | null,
  anchor: GuideRect | null,
): { left: number; top: number; width: number } {
  const width = Math.min(CARD_WIDTH, bounds.width - EDGE * 2);
  const height = Math.min(CARD_HEIGHT, bounds.height - EDGE * 2);
  const clampLeft = (left: number) =>
    Math.min(Math.max(EDGE, left), bounds.width - width - EDGE);
  const clampTop = (top: number) =>
    Math.min(Math.max(EDGE, top), bounds.height - height - EDGE);
  if (rect) {
    const below = rect.top + rect.height + CARD_GAP;

    return {
      left: clampLeft(rect.left + rect.width / 2 - width / 2),
      top:
        below + height < bounds.height ? below : clampTop(rect.top - CARD_GAP - height),
      width,
    };
  }
  const box = anchor ?? { left: 0, top: 0, width: bounds.width, height: bounds.height };

  return {
    left: clampLeft(box.left + box.width / 2 - width / 2),
    top: clampTop(box.top + box.height / 2 - height / 2),
    width,
  };
}
