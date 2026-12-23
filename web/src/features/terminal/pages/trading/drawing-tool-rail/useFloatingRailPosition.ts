import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent, RefObject } from 'react';
import { constrainRailPosition, type RailPosition } from './position.ts';
import { terminalStorage } from '../../../integration/storage.ts';

function readPosition(key?: string): RailPosition {
  try {
    const saved = key ? JSON.parse(terminalStorage.getItem(key) ?? 'null') : null;
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      return { x: saved.x, y: saved.y };
    }
  } catch {
    /* A malformed cached position must not make the toolbar inaccessible. */
  }

  return { x: 4, y: 4 };
}

export function useFloatingRailPosition(
  railRef: RefObject<HTMLElement | null>,
  docked: boolean,
  layoutKey: string,
  storageKey?: string,
) {
  const [position, setPosition] = useState<RailPosition>(() => readPosition(storageKey));
  const currentPosition = useRef(position);
  const dragging = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origin: RailPosition;
  } | null>(null);

  const constrain = useCallback(
    (next: RailPosition) => {
      const rail = railRef.current;
      const parent = rail?.parentElement;
      if (!rail || !parent || !parent.clientWidth || !parent.clientHeight) {
        return next;
      }
      const axis = parent.querySelector<HTMLElement>(
        '[data-testid="chart-axis-controls"]',
      );
      const axisHeight = axis?.offsetHeight ?? 0;
      const reserved = `${axisHeight}px`;
      if (rail.style.getPropertyValue('--floating-axis-height') !== reserved) {
        rail.style.setProperty('--floating-axis-height', reserved);
      }

      return constrainRailPosition(
        next,
        { width: rail.offsetWidth, height: rail.offsetHeight },
        {
          width: parent.clientWidth,
          height: Math.max(0, parent.clientHeight - axisHeight),
        },
      );
    },
    [railRef],
  );

  useLayoutEffect(() => {
    dragging.current = null;
    const rail = railRef.current;
    const parent = rail?.parentElement;
    if (docked || !rail || !parent) {
      return;
    }
    const keepVisible = () => {
      const next = constrain(currentPosition.current);
      currentPosition.current = next;
      setPosition((previous) =>
        next.x === previous.x && next.y === previous.y ? previous : next,
      );
    };
    keepVisible();
    const observer = new ResizeObserver(keepVisible);
    observer.observe(parent);
    observer.observe(rail);
    const axis = parent.querySelector('[data-testid="chart-axis-controls"]');
    if (axis) {
      observer.observe(axis);
    }

    return () => observer.disconnect();
  }, [docked, layoutKey, railRef, constrain]);

  useEffect(() => {
    const move = (event: globalThis.PointerEvent) => {
      const drag = dragging.current;
      if (!drag || event.pointerId !== drag.pointerId || docked) {
        return;
      }
      const next = constrain({
        x: drag.origin.x + event.clientX - drag.startX,
        y: drag.origin.y + event.clientY - drag.startY,
      });
      currentPosition.current = next;
      setPosition(next);
    };
    const stop = () => {
      if (dragging.current && storageKey) {
        terminalStorage.setItem(storageKey, JSON.stringify(currentPosition.current));
      }
      dragging.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);

    return () => {
      dragging.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
  }, [docked, constrain, storageKey]);

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (docked || event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragging.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: position,
    };
  };
  const style: CSSProperties | undefined = docked
    ? undefined
    : { left: position.x, top: position.y };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const directions: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const direction = directions[event.key];
    if (docked || !direction) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? 1 : 10;
    const next = constrain({
      x: currentPosition.current.x + direction[0] * step,
      y: currentPosition.current.y + direction[1] * step,
    });
    currentPosition.current = next;
    setPosition(next);
    if (storageKey) {
      terminalStorage.setItem(storageKey, JSON.stringify(next));
    }
  };

  return { style, onPointerDown, onKeyDown };
}
