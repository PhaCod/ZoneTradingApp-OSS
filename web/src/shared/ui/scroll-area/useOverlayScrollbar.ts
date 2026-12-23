import { useCallback, useEffect, useMemo } from 'react';
import { useOverlayScrollbars } from 'overlayscrollbars-react';
import type { OverlayScrollbars } from 'overlayscrollbars';

import { overlayScrollbarOptions } from './options.ts';

import { clearScrollbarPadding, updateScrollbarPadding } from './scrollbar-padding.ts';

import type { ScrollbarPaddingOptions } from './types.ts';

import './scroll-area.css';

/**
 * Enhance an existing HeroUI scroll surface without
 * wrapping its React-owned children.
 */
export function useOverlayScrollbar(
  axis: 'vertical' | 'horizontal' = 'vertical',
  { autoPadding = false, scrollbarGap = 2 }: ScrollbarPaddingOptions = {},
) {
  const options = useMemo(
    () => ({
      ...overlayScrollbarOptions,
      overflow: {
        x: axis === 'horizontal' ? ('scroll' as const) : ('hidden' as const),

        y: axis === 'vertical' ? ('scroll' as const) : ('hidden' as const),
      },
    }),
    [axis],
  );

  const configurePadding = useCallback(
    (instance: OverlayScrollbars) => {
      updateScrollbarPadding(instance, {
        autoPadding,
        scrollbarGap,
      });
    },
    [autoPadding, scrollbarGap],
  );

  const events = useMemo(
    () => ({
      initialized: configurePadding,
      updated: configurePadding,
      destroyed: clearScrollbarPadding,
    }),
    [configurePadding],
  );

  const [initialize, getInstance] = useOverlayScrollbars({
    options,
    events,
  });

  useEffect(() => {
    const instance = getInstance();

    if (instance) {
      configurePadding(instance);
    }
  }, [getInstance, configurePadding]);

  return useCallback(
    (element: HTMLElement | null) => {
      if (element) {
        initialize({
          target: element,
          elements: {
            viewport: element,
          },
        });
      } else {
        getInstance()?.destroy();
      }
    },
    [initialize, getInstance],
  );
}
