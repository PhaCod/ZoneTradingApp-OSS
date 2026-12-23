import type { OverlayScrollbars } from 'overlayscrollbars';

import type { ScrollbarPaddingOptions } from './types.ts';

function setCSSVariable(element: HTMLElement, property: string, value: string) {
  if (element.style.getPropertyValue(property) !== value) {
    element.style.setProperty(property, value);
  }
}

export function clearScrollbarPadding(instance: OverlayScrollbars) {
  const { viewport } = instance.elements();

  viewport.removeAttribute('data-zt-auto-padding');

  viewport.style.removeProperty('--zt-scroll-padding-right');
  viewport.style.removeProperty('--zt-scroll-padding-left');
  viewport.style.removeProperty('--zt-scroll-padding-bottom');
}

export function updateScrollbarPadding(
  instance: OverlayScrollbars,
  { autoPadding = false, scrollbarGap = 2 }: ScrollbarPaddingOptions = {},
) {
  if (!autoPadding) {
    clearScrollbarPadding(instance);

    return;
  }

  const { viewport, scrollbarVertical, scrollbarHorizontal } = instance.elements();

  const { hasOverflow, overflowStyle, directionRTL } = instance.state();

  const gap = Number.isFinite(scrollbarGap) ? Math.max(0, scrollbarGap) : 0;

  const hasVerticalScrollbar = hasOverflow.y && overflowStyle.y === 'scroll';

  const hasHorizontalScrollbar = hasOverflow.x && overflowStyle.x === 'scroll';

  const verticalPadding = hasVerticalScrollbar
    ? scrollbarVertical.scrollbar.offsetWidth + gap
    : 0;

  const horizontalPadding = hasHorizontalScrollbar
    ? scrollbarHorizontal.scrollbar.offsetHeight + gap
    : 0;

  setCSSVariable(
    viewport,
    '--zt-scroll-padding-right',
    `${directionRTL ? 0 : verticalPadding}px`,
  );

  setCSSVariable(
    viewport,
    '--zt-scroll-padding-left',
    `${directionRTL ? verticalPadding : 0}px`,
  );

  setCSSVariable(viewport, '--zt-scroll-padding-bottom', `${horizontalPadding}px`);

  if (!viewport.hasAttribute('data-zt-auto-padding')) {
    viewport.setAttribute('data-zt-auto-padding', '');
  }
}
