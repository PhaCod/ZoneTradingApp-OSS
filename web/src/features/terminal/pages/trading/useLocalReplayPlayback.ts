import { useEffect } from 'react';
import { useReplayTradingStore } from '../../services/replayTradingStore.ts';
import type { Candle } from '../../services/schemas.ts';
import { useTradingStore } from '../../services/store/store.tsx';
import { TF_INTERVAL_MS, type Timeframe } from './constants.ts';

export function useLocalReplayPlayback(candles: Candle[], timeframe: Timeframe): void {
  const isReplaying = useTradingStore((state) => state.isReplaying);
  const replayPaused = useTradingStore((state) => state.replayPaused);
  const replaySpeed = useTradingStore((state) => state.replaySpeed);
  const multiChartMode = useTradingStore((state) => state.multiChartMode);
  const replayStep = useTradingStore((state) => state.replayStep);

  useEffect(() => {
    if (
      !isReplaying ||
      replayPaused ||
      multiChartMode ||
      candles.length === 0 ||
      replayStep !== 'chart'
    ) {
      return;
    }
    const ordered = [...candles].sort((a, b) => Number(a.time) - Number(b.time));
    const start = Number(ordered[0]!.time) * 1000;
    const end = Number(ordered[ordered.length - 1]!.time) * 1000;
    const intervalMs = TF_INTERVAL_MS[timeframe] ?? 60_000;
    let cursor = useTradingStore.getState().replayCursorTimestamp ?? start;
    let frame = 0;
    let previous = performance.now();

    const step = (now: number) => {
      if (useTradingStore.getState().replayPaused) {
        return;
      }
      if (now - previous < 100) {
        frame = requestAnimationFrame(step);

        return;
      }
      const elapsed = Math.min(250, now - previous);
      previous = now;
      if (useReplayTradingStore.getState().loading) {
        frame = requestAnimationFrame(step);

        return;
      }
      cursor = Math.min(end, cursor + (elapsed * replaySpeed * intervalMs) / 1000);
      useTradingStore.setState({ replayCursorTimestamp: cursor });
      if (cursor >= end) {
        useTradingStore.setState({ replayPaused: true });

        return;
      }
      frame = requestAnimationFrame(step);
    };

    frame = requestAnimationFrame(step);

    return () => cancelAnimationFrame(frame);
  }, [
    candles,
    timeframe,
    isReplaying,
    replayPaused,
    replaySpeed,
    multiChartMode,
    replayStep,
  ]);
}
