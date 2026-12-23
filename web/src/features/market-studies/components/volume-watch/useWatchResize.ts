import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import type { WatchPosition } from './position.ts';
import {
  readWatchSize,
  resizeWatchCorner,
  watchPositionAfterResize,
  type WatchSize,
  type WatchCorner,
  type WatchLimits,
} from './size.ts';

interface ResizeDraft extends WatchSize, WatchPosition {}

export function useWatchResize(
  panelRef: RefObject<HTMLElement | null>,
  value: unknown,
  onCommit: (size: WatchSize, position: WatchPosition) => void,
  limits?: WatchLimits,
) {
  const [draft, setDraft] = useState<ResizeDraft | null>(null);
  const cleanup = useRef<() => void>(() => {});
  const commitRef = useRef(onCommit);
  useEffect(() => {
    commitRef.current = onCommit;
  }, [onCommit]);
  useEffect(() => () => cleanup.current(), []);
  const saved = readWatchSize(value, limits);

  const geometry = () => {
    const panel = panelRef.current;
    const parent = panel?.offsetParent;
    if (!panel || !(parent instanceof HTMLElement)) {
      return null;
    }

    return {
      origin: { x: panel.offsetLeft, y: panel.offsetTop },
      size: { width: panel.offsetWidth, height: panel.offsetHeight },
      parent: { width: parent.clientWidth, height: parent.clientHeight },
    };
  };
  const onResizePointerDown = (
    event: PointerEvent<HTMLElement>,
    corner: WatchCorner = 'se',
  ) => {
    const initial = geometry();
    if (event.button !== 0 || !initial) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    cleanup.current();
    const start = { x: event.clientX, y: event.clientY };
    let frame: ResizeDraft = { ...initial.size, ...initial.origin };
    let moved = false;
    const move = (next: globalThis.PointerEvent) => {
      frame = resizeWatchCorner(
        { ...initial.size, ...initial.origin },
        { x: next.clientX - start.x, y: next.clientY - start.y },
        initial.parent,
        corner,
        limits,
      );
      moved ||= Math.abs(next.clientX - start.x) + Math.abs(next.clientY - start.y) >= 3;
      if (moved) {
        setDraft(frame);
      }
    };
    const finish = () => {
      cleanup.current();
      if (moved) {
        commitRef.current(
          { width: frame.width, height: frame.height },
          watchPositionAfterResize(frame, frame, initial.parent),
        );
      }
      setDraft(null);
    };
    const cancel = () => {
      cleanup.current();
      setDraft(null);
    };
    cleanup.current = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
  };
  const onResizeKeyDown = (
    event: KeyboardEvent<HTMLElement>,
    corner: WatchCorner = 'se',
  ) => {
    const deltas = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    }[event.key];
    const initial = geometry();
    if (!deltas || !initial) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? 1 : 10;
    const frame = resizeWatchCorner(
      { ...initial.size, ...initial.origin },
      { x: deltas[0]! * step, y: deltas[1]! * step },
      initial.parent,
      corner,
      limits,
    );
    commitRef.current(
      { width: frame.width, height: frame.height },
      watchPositionAfterResize(frame, frame, initial.parent),
    );
  };
  const dimensions = draft ?? saved;
  const sizeStyle: CSSProperties = dimensions
    ? { width: dimensions.width, height: dimensions.height }
    : {};
  if (draft) {
    Object.assign(sizeStyle, {
      left: draft.x,
      top: draft.y,
      right: 'auto',
      bottom: 'auto',
    });
  }

  return { sizeStyle, resizing: draft !== null, onResizePointerDown, onResizeKeyDown };
}
