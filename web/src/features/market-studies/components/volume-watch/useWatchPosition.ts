import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import {
  clampWatchPixels,
  readWatchPosition,
  watchTravel,
  type WatchPosition,
} from './position.ts';
import { readWatchSize, type WatchLimits } from './size.ts';

export function useWatchPosition(
  value: unknown,
  onCommit: (value: WatchPosition) => void,
  sizeValue?: unknown,
  limits?: WatchLimits,
) {
  const panelRef = useRef<HTMLElement | null>(null);
  const cleanup = useRef<() => void>(() => {});
  const current = useRef(onCommit);
  useEffect(() => {
    current.current = onCommit;
  }, [onCommit]);
  const [measuredTravel, setTravel] = useState<WatchPosition>({ x: 0, y: 0 });
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const [draft, setDraft] = useState<WatchPosition | null>(null);
  const saved = readWatchPosition(value);
  useEffect(() => {
    const panel = panelRef.current;
    const parent = panel?.offsetParent;
    if (!panel || !(parent instanceof HTMLElement)) {
      return;
    }
    const measure = () => {
      setBounds((previous) =>
        previous.width === parent.clientWidth && previous.height === parent.clientHeight
          ? previous
          : { width: parent.clientWidth, height: parent.clientHeight },
      );
      const next = watchTravel(
        parent.clientWidth,
        parent.clientHeight,
        panel.offsetWidth,
        panel.offsetHeight,
      );
      // ResizeObserver runs before paint. Do not defer these bounds another
      // frame or a released corner resize briefly uses the previous travel.
      setTravel((previous) =>
        previous.x === next.x && previous.y === next.y ? previous : next,
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    observer.observe(parent);
    measure();

    return () => {
      observer.disconnect();
      cleanup.current();
    };
  }, []);

  const size = readWatchSize(sizeValue, limits);
  // Size and normalized position commit together. Derive their travel together
  // too, without one render using the previous ResizeObserver measurement.
  const travel = size
    ? watchTravel(
        bounds.width,
        bounds.height,
        Math.min(size.width, Math.max(0, bounds.width - 24)),
        Math.min(size.height, Math.max(0, bounds.height - 30)),
      )
    : measuredTravel;

  const position =
    draft ?? (saved ? { x: saved.x * travel.x, y: saved.y * travel.y } : null);
  const commit = (point: WatchPosition) => {
    current.current({
      x: travel.x ? point.x / travel.x : 0,
      y: travel.y ? point.y / travel.y : 0,
    });
    setDraft(null);
  };
  const initial = () => ({
    x: panelRef.current?.offsetLeft ?? 0,
    y: panelRef.current?.offsetTop ?? 0,
  });
  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    cleanup.current();
    const from = initial();
    const start = { x: event.clientX, y: event.clientY };
    let point = from;
    let moved = false;
    const move = (next: globalThis.PointerEvent) => {
      point = clampWatchPixels(
        from.x + next.clientX - start.x,
        from.y + next.clientY - start.y,
        travel,
      );
      moved ||= Math.abs(next.clientX - start.x) + Math.abs(next.clientY - start.y) >= 3;
      if (moved) {
        setDraft(point);
      }
    };
    const stop = () => {
      cleanup.current();
      if (moved) {
        commit(point);
      }
    };
    const cancel = () => {
      cleanup.current();
      setDraft(null);
    };
    cleanup.current = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const delta = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    }[event.key];
    if (!delta) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const start = initial();
    const step = event.shiftKey ? 1 : 10;
    commit(
      clampWatchPixels(start.x + delta[0]! * step, start.y + delta[1]! * step, travel),
    );
  };
  const style: CSSProperties = position
    ? {
        left: Math.min(position.x, travel.x),
        top: Math.min(position.y, travel.y),
        right: 'auto',
        bottom: 'auto',
      }
    : {};

  return { panelRef, onPointerDown, onKeyDown, style, dragging: draft !== null };
}
