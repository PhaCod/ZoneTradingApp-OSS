import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, TouchEvent as ReactTouchEvent } from 'react';
import { terminalReloadEvent, terminalStorage } from '../../integration/storage.ts';

const STORAGE_KEY = 'bottomPanelHeight';
const DEFAULT_HEIGHT = 220;
const MIN_HEIGHT = 100;
const MAX_HEIGHT = 600;

function savedHeight(): number {
  const saved = Number.parseInt(terminalStorage.getItem(STORAGE_KEY) ?? '', 10);

  return Number.isFinite(saved) ? saved : DEFAULT_HEIGHT;
}

const pointerY = (event: MouseEvent | TouchEvent): number =>
  'touches' in event ? (event.touches[0]?.clientY ?? 0) : event.clientY;

/**
 * Height of the bottom panel and the drag handler of the splitter between it and
 * the chart. Dragging up grows the panel; the final height is kept per browser.
 */
export function useBottomPanelResize() {
  const [bottomPanelHeight, setBottomPanelHeight] = useState(savedHeight);
  const heightRef = useRef(bottomPanelHeight);
  heightRef.current = bottomPanelHeight;

  // A workspace reload restores the height saved with it.
  useEffect(() => {
    const reload = () => {
      const height = Number(terminalStorage.getItem(STORAGE_KEY));
      if (Number.isFinite(height) && height > 0) {
        setBottomPanelHeight(height);
      }
    };
    window.addEventListener(terminalReloadEvent, reload);

    return () => window.removeEventListener(terminalReloadEvent, reload);
  }, []);

  const handleResizeStart = useCallback((event: ReactMouseEvent | ReactTouchEvent) => {
    event.preventDefault();
    const startY = pointerY(event.nativeEvent);
    const startHeight = heightRef.current;

    const onMove = (moveEvent: MouseEvent | TouchEvent) => {
      const next = startHeight + startY - pointerY(moveEvent);
      const clamped = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, next));
      heightRef.current = clamped;
      setBottomPanelHeight(clamped);
    };
    const onUp = () => {
      terminalStorage.setItem(STORAGE_KEY, String(heightRef.current));
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onUp);
  }, []);

  return { bottomPanelHeight, handleResizeStart };
}
