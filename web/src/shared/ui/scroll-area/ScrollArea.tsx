import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';

import { OverlayScrollbarsComponent } from 'overlayscrollbars-react';
import type { OverlayScrollbars } from 'overlayscrollbars';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';

import { overlayScrollbarOptions } from './options.ts';

import { clearScrollbarPadding, updateScrollbarPadding } from './scrollbar-padding.ts';

import type { ScrollAreaProps } from './types.ts';

import './scroll-area.css';

export function ScrollArea({
  label,
  horizontal = false,
  autoPadding = false,
  scrollbarGap = 2,
  skeleton,
  className = '',
  children,
  viewportRef,
  ...props
}: ScrollAreaProps) {
  const instanceRef = useRef<OverlayScrollbars | null>(null);
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  useImperativeHandle<HTMLElement | null, HTMLElement | null>(
    viewportRef,
    () => viewport,
    [viewport],
  );

  const options = useMemo(
    () => ({
      ...overlayScrollbarOptions,
      overflow: {
        x: horizontal ? ('scroll' as const) : ('hidden' as const),
        y: 'scroll' as const,
      },
    }),
    [horizontal],
  );

  const configureViewport = useCallback(
    (instance: OverlayScrollbars) => {
      instanceRef.current = instance;

      const viewport = instance.elements().viewport;

      setViewport(viewport);

      if (viewport.getAttribute('tabindex') !== '0') {
        viewport.tabIndex = 0;
      }

      if (viewport.getAttribute('role') !== 'region') {
        viewport.setAttribute('role', 'region');
      }

      if (viewport.getAttribute('aria-label') !== label) {
        viewport.setAttribute('aria-label', label);
      }

      updateScrollbarPadding(instance, {
        autoPadding,
        scrollbarGap,
      });
    },
    [label, autoPadding, scrollbarGap],
  );

  const handleDestroyed = useCallback((instance: OverlayScrollbars) => {
    clearScrollbarPadding(instance);

    if (instanceRef.current === instance) {
      instanceRef.current = null;
    }

    setViewport(null);
  }, []);

  const events = useMemo(
    () => ({
      initialized: configureViewport,
      updated: configureViewport,
      destroyed: handleDestroyed,
    }),
    [configureViewport, handleDestroyed],
  );

  // Cập nhật khi autoPadding hoặc scrollbarGap thay đổi
  // mà không cần destroy và khởi tạo lại scrollbar.
  useEffect(() => {
    const instance = instanceRef.current;

    if (!instance) {
      return;
    }

    configureViewport(instance);
  }, [configureViewport]);

  if (skeleton) {
    return <SkeletonBlock height={220} />;
  }

  return (
    <OverlayScrollbarsComponent
      {...props}
      className={`zt-scroll-area ${className}`}
      options={options}
      events={events}
    >
      {children}
    </OverlayScrollbarsComponent>
  );
}
