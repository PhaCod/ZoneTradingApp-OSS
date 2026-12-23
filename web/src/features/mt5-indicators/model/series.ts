import type { BridgeObject, BridgePayload, BridgeTemplate } from './api.ts';

/** What the client holds for one subscription, rebuilt from Core's deltas. */
export type Mt5Series = {
  seq: number;
  window: number;
  times: number[];
  buffers: (number | null)[][];
  objects: BridgeObject[];
  comment: string;
  template: BridgeTemplate;
};

function indexOfTime(times: readonly number[], time: number): number {
  let lo = 0;
  let hi = times.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const value = times[mid]!;
    if (value === time) {
      return mid;
    }
    if (value < time) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return -1;
}

/**
 * Applies a payload. Returns the new series, the unchanged one when the payload
 * carries no snapshot, or null when a delta no longer lines up (read it again
 * from the start).
 */
export function mergePayload(
  current: Mt5Series | null,
  payload: BridgePayload,
): Mt5Series | null {
  if (!payload.times || !payload.buffers || payload.seq === current?.seq) {
    return current;
  }
  const window = payload.window ?? current?.window ?? 0;
  if (payload.full || !current) {
    if (!payload.template && !current) {
      return null;
    }

    return {
      seq: payload.seq,
      window,
      times: payload.times,
      buffers: payload.buffers,
      objects: payload.objects ?? current?.objects ?? [],
      comment: payload.comment ?? current?.comment ?? '',
      template: payload.template ?? current!.template,
    };
  }
  const start = payload.start ?? 0;
  let offset = 0;
  if (start > 0) {
    if (payload.first === null || payload.first === undefined) {
      return null;
    }
    offset = indexOfTime(current.times, payload.first);
    if (offset < 0 || offset + start > current.times.length) {
      return null;
    }
  }
  if (payload.buffers.length !== current.buffers.length) {
    return null;
  }

  return {
    seq: payload.seq,
    window,
    times: current.times.slice(offset, offset + start).concat(payload.times),
    buffers: payload.buffers.map((column, index) =>
      current.buffers[index]!.slice(offset, offset + start).concat(column),
    ),
    objects: payload.objects ?? current.objects,
    comment: payload.comment ?? current.comment,
    template: payload.template ?? current.template,
  };
}
