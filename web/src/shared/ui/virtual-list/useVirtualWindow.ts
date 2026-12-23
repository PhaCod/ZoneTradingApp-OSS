import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import './virtual-list.css';

/** First item whose end is beyond the scroll offset (also works for section labels). */
function firstAt(offsets: readonly number[], offset: number) {
  let low = 0;
  let high = Math.max(0, offsets.length - 1);
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (offsets[middle + 1]! <= offset) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }

  return low;
}

export function useVirtualWindow({
  count,
  rowHeight,
  sizes,
  overscan = 4,
  scrollMargin = 0,
  resetKey,
  retainIndices = [],
  horizontal = false,
}: {
  count: number;
  rowHeight: number;
  sizes?: readonly number[];
  overscan?: number;
  scrollMargin?: number;
  resetKey?: unknown;
  retainIndices?: readonly number[];
  horizontal?: boolean;
}) {
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  const [range, setRange] = useState({ start: 0, end: 16 });
  const viewportRef = useCallback((node: HTMLElement | null) => {
    node?.setAttribute('data-virtual-scroll', '');
    setViewport(node);
  }, []);
  const offsets = useMemo(() => {
    const result = [0];
    for (let index = 0; index < count; index++) {
      result.push(result[index]! + (sizes?.[index] ?? rowHeight));
    }

    return result;
  }, [count, rowHeight, sizes]);
  const totalSize = offsets[count] ?? 0;
  const measure = useCallback(() => {
    if (!viewport) {
      return;
    }
    const position =
      (horizontal ? viewport.scrollLeft : viewport.scrollTop) - scrollMargin;
    const size = horizontal ? viewport.clientWidth : viewport.clientHeight;
    const start = Math.max(0, firstAt(offsets, Math.max(0, position)) - overscan);
    const end = Math.min(count, firstAt(offsets, position + size) + overscan + 1);
    setRange((current) =>
      current.start === start && current.end === end ? current : { start, end },
    );
  }, [viewport, horizontal, scrollMargin, offsets, overscan, count]);

  useLayoutEffect(() => {
    if (!viewport) {
      return;
    }
    let frame = 0;
    const queue = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const observer = new ResizeObserver(queue);
    observer.observe(viewport);
    viewport.addEventListener('scroll', queue, { passive: true });
    queue();

    return () => {
      observer.disconnect();
      viewport.removeEventListener('scroll', queue);
      cancelAnimationFrame(frame);
    };
  }, [viewport, measure]);

  useLayoutEffect(() => {
    if (viewport) {
      viewport.scrollTo?.(
        horizontal ? { left: 0, behavior: 'instant' } : { top: 0, behavior: 'instant' },
      );
      viewport.dispatchEvent(new Event('scroll'));
    }
  }, [resetKey, viewport, horizontal]);

  const scrollToIndex = useCallback(
    (index: number, align: 'nearest' | 'start' = 'nearest') => {
      if (!viewport || index < 0 || index >= count) {
        return;
      }
      const position = horizontal ? viewport.scrollLeft : viewport.scrollTop;
      const size = horizontal ? viewport.clientWidth : viewport.clientHeight;
      const start = offsets[index]! + scrollMargin;
      const end = offsets[index + 1]! + scrollMargin;
      const next =
        align === 'start' || start < position + scrollMargin
          ? start - scrollMargin
          : end > position + size
            ? end - size
            : position;
      viewport.scrollTo?.(
        horizontal
          ? { left: next, behavior: 'instant' }
          : { top: next, behavior: 'instant' },
      );
      measure();
    },
    [viewport, horizontal, count, offsets, scrollMargin, measure],
  );
  const indices = useMemo(() => {
    // Clamp before rendering when a filter shrinks a list at its previous bottom.
    const end = Math.min(count, range.end);
    const start = Math.min(range.start, Math.max(0, end - 1));

    return [
      ...new Set([
        ...Array.from({ length: Math.max(0, end - start) }, (_, index) => start + index),
        ...retainIndices.filter((index) => index >= 0 && index < count),
      ]),
    ].sort((left, right) => left - right);
  }, [count, range, retainIndices]);

  return { viewportRef, indices, offsets, totalSize, scrollToIndex };
}
