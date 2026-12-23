export interface ChartTimeRange {
  from: number;
  to: number;
}

export interface ChartCrosshairPoint {
  time: number | null;
  price: number | null;
  sourceId?: string;
}

type RafHandle = number;

function scheduleFrame(callback: () => void): RafHandle | null {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    return globalThis.requestAnimationFrame(callback);
  }

  return null;
}

function cancelFrame(handle: RafHandle | null) {
  if (handle !== null && typeof globalThis.cancelAnimationFrame === 'function') {
    globalThis.cancelAnimationFrame(handle);
  }
}

/** Main chart publishes directly to native indicator panes without React renders. */
export function createTimeRangeLink() {
  let current: ChartTimeRange | null = null;
  let pending: ChartTimeRange | null = null;
  let lastDelivered: ChartTimeRange | null = null;
  let rafId: RafHandle | null = null;
  const listeners = new Set<(range: ChartTimeRange) => void>();

  const flush = () => {
    rafId = null;
    const next = pending;
    pending = null;
    if (!next) {
      return;
    }
    if (
      lastDelivered &&
      Object.is(lastDelivered.from, next.from) &&
      Object.is(lastDelivered.to, next.to)
    ) {
      return;
    }
    lastDelivered = next;
    for (const listener of listeners) {
      listener(next);
    }
  };

  const dispose = () => {
    cancelFrame(rafId);
    rafId = null;
    pending = null;
    listeners.clear();
  };

  return {
    publish(range: ChartTimeRange) {
      if (
        current &&
        Object.is(current.from, range.from) &&
        Object.is(current.to, range.to)
      ) {
        return;
      }
      current = range;
      if (!listeners.size) {
        return;
      }
      pending = range;
      if (rafId !== null) {
        return;
      }
      const handle = scheduleFrame(flush);
      if (handle === null) {
        flush();
      } else {
        rafId = handle;
      }
    },
    subscribe(listener: (range: ChartTimeRange) => void) {
      listeners.add(listener);
      if (current) {
        listener(current);
      }

      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          cancelFrame(rafId);
          rafId = null;
          pending = null;
        }
      };
    },
    dispose,
  };
}

/**
 * Coalesces rapid multi-pane crosshair move callbacks via requestAnimationFrame
 * and deduplicates consecutive identical timestamp/price coordinates.
 */
export function createCrosshairSyncLink() {
  let current: ChartCrosshairPoint | null = null;
  let pending: ChartCrosshairPoint | null = null;
  let lastDelivered: ChartCrosshairPoint | null = null;
  let rafId: RafHandle | null = null;
  const listeners = new Set<(point: ChartCrosshairPoint) => void>();

  const samePoint = (a: ChartCrosshairPoint | null, b: ChartCrosshairPoint) =>
    a !== null &&
    Object.is(a.time, b.time) &&
    Object.is(a.price, b.price) &&
    a.sourceId === b.sourceId;

  const flush = () => {
    rafId = null;
    const next = pending;
    pending = null;
    if (!next || samePoint(lastDelivered, next)) {
      return;
    }
    lastDelivered = next;
    for (const listener of listeners) {
      listener(next);
    }
  };

  const dispose = () => {
    cancelFrame(rafId);
    rafId = null;
    pending = null;
    listeners.clear();
  };

  return {
    publish(point: ChartCrosshairPoint) {
      if (samePoint(current, point)) {
        return;
      }
      current = point;
      if (!listeners.size) {
        return;
      }
      pending = point;
      if (rafId !== null) {
        return;
      }
      const handle = scheduleFrame(flush);
      if (handle === null) {
        flush();
      } else {
        rafId = handle;
      }
    },
    subscribe(listener: (point: ChartCrosshairPoint) => void) {
      listeners.add(listener);
      if (current) {
        listener(current);
      }

      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          cancelFrame(rafId);
          rafId = null;
          pending = null;
        }
      };
    },
    dispose,
  };
}
