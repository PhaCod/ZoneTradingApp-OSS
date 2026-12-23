import type { VolumeBubble } from '../calculations/bubbles.ts';

export interface BubbleAlert {
  symbol: string;
  timeframe: string;
  seconds: number;
  bubble: VolumeBubble;
}
interface TimeframeState {
  watermark: number;
  seen: Set<string>;
}

/** Seeds existing history once. Candle close and subsequent volume changes are not new events. */
export class BubbleAlertTracker {
  private frames = new Map<string, TimeframeState>();
  private scope: string;

  constructor(scope = '') {
    this.scope = scope;
  }

  observe(
    symbol: string,
    timeframe: string,
    seconds: number,
    latest: VolumeBubble | null,
    currentBarTime: number,
  ): BubbleAlert | null {
    const key = `${this.scope}:${symbol}:${seconds}`;
    const identity = latest ? `${latest.time}:${latest.direction}` : '';
    let state = this.frames.get(key);
    if (!state) {
      state = { watermark: currentBarTime, seen: new Set(identity ? [identity] : []) };
      this.frames.set(key, state);

      return null;
    }
    if (!latest || latest.time < state.watermark || state.seen.has(identity)) {
      return null;
    }
    state.seen.add(identity);
    state.watermark = Math.max(state.watermark, latest.time);
    if (state.seen.size > 128) {
      state.seen.delete(state.seen.values().next().value!);
    }

    return { symbol, timeframe, seconds, bubble: latest };
  }
}

const announced = new Set<string>();
export function claimBubbleAlert(owner: string, event: BubbleAlert): boolean {
  const key = `${owner}:${event.symbol}:${event.seconds}:${event.bubble.time}:${event.bubble.direction}`;
  if (announced.has(key)) {
    return false;
  }
  announced.add(key);
  if (announced.size > 2048) {
    announced.delete(announced.values().next().value!);
  }

  return true;
}
