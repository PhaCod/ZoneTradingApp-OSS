import { useEffect, useMemo, useState } from 'react';
import type { Symbol } from '../../services/schemas.ts';
import { countdownEndMs } from './candleCountdown.ts';
import type { Timeframe } from './constants.ts';
import { formatCountdown } from './utils.ts';

export function useCandleCountdown({
  openMs,
  timeframe,
  isReplaying,
  cursor,
  symbolInfo,
  enabled = true,
}: {
  openMs: number | null;
  timeframe: Timeframe;
  isReplaying: boolean;
  cursor: number | null;
  symbolInfo?: Symbol;
  enabled?: boolean;
}): string {
  const [wallClock, setWallClock] = useState(Date.now);
  useEffect(() => {
    if (isReplaying || !enabled) {
      return;
    }
    setWallClock(Date.now());
    const timer = setInterval(() => setWallClock(Date.now()), 1_000);

    return () => clearInterval(timer);
  }, [isReplaying, enabled]);
  const timestamp = isReplaying ? cursor : wallClock;
  const minute = timestamp == null ? null : Math.floor(timestamp / 60_000);
  const end = useMemo(
    () =>
      enabled
        ? countdownEndMs({
            openMs,
            timeframe,
            timestamp: minute == null ? null : Math.max(openMs ?? 0, minute * 60_000),
            symbolInfo,
          })
        : null,
    [openMs, timeframe, minute, symbolInfo, enabled],
  );

  return end == null || timestamp == null || timestamp < (openMs ?? 0) || timestamp >= end
    ? ''
    : formatCountdown(Math.ceil((end - timestamp) / 1_000));
}
