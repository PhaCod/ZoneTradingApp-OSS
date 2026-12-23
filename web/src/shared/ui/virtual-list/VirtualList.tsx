import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type Ref,
} from 'react';

import { ScrollArea } from '../scroll-area/ScrollArea.tsx';
import { cn } from '../../lib/cn.ts';
import { useVirtualWindow } from './useVirtualWindow.ts';

export interface VirtualListHandle {
  scrollToIndex: (index: number, align?: 'nearest' | 'start') => void;
}

export function VirtualList<T>({
  items,
  rowHeight,
  label,
  className,
  resetKey,
  children,
  getKey,
  handleRef,
}: {
  items: readonly T[];
  rowHeight: number;
  label: string;
  className?: string;
  resetKey?: unknown;
  getKey: (item: T, index: number) => string;
  children: (item: T, index: number) => ReactNode;
  handleRef?: Ref<VirtualListHandle>;
}) {
  const { viewportRef, indices, offsets, totalSize, scrollToIndex } = useVirtualWindow({
    count: items.length,
    rowHeight,
    resetKey,
  });
  useImperativeHandle(handleRef, () => ({ scrollToIndex }), [scrollToIndex]);
  const contentRef = useRef<HTMLDivElement>(null);
  const focusedIndex = useRef(0);
  const pendingFocus = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (pendingFocus.current !== null) {
      const element = contentRef.current?.querySelector<HTMLElement>(
        `[data-virtual-index="${pendingFocus.current}"] :is(button, [role="option"])`,
      );
      if (element) {
        element.focus({ preventScroll: true });
        pendingFocus.current = null;
      }
    }
  }, [indices]);

  return (
    <ScrollArea
      label={label}
      className={cn('zt-virtual-list', className)}
      viewportRef={viewportRef}
      style={{ height: Math.min(totalSize, 320) }}
    >
      <div
        ref={contentRef}
        style={{ height: totalSize, position: 'relative' }}
        onKeyDown={(event) => {
          if (event.defaultPrevented || !items.length) {
            return;
          }
          const index = focusedIndex.current;
          const next =
            event.key === 'ArrowDown'
              ? index + 1
              : event.key === 'ArrowUp'
                ? index - 1
                : event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? items.length - 1
                    : event.key === 'PageDown'
                      ? index + 5
                      : event.key === 'PageUp'
                        ? index - 5
                        : null;
          if (next !== null) {
            event.preventDefault();
            pendingFocus.current = Math.max(0, Math.min(items.length - 1, next));
            scrollToIndex(pendingFocus.current);
            const target = contentRef.current?.querySelector<HTMLElement>(
              `[data-virtual-index="${pendingFocus.current}"] :is(button, [role="option"])`,
            );
            if (target) {
              target.focus({ preventScroll: true });
              pendingFocus.current = null;
            }
          }
        }}
      >
        {indices.map((index) => (
          <div
            key={getKey(items[index]!, index)}
            role="presentation"
            data-virtual-index={index}
            onFocusCapture={() => {
              focusedIndex.current = index;
            }}
            style={{
              position: 'absolute',
              top: offsets[index],
              height: rowHeight,
              width: '100%',
            }}
          >
            {children(items[index]!, index)}
          </div>
        ))}
      </div>
    </ScrollArea>
  );
}
