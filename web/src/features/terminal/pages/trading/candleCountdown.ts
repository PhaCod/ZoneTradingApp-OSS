import type { Symbol } from '../../services/schemas.ts';
import { TF_INTERVAL_MS, type Timeframe } from './constants.ts';
import { isMarketScheduledOpen } from './marketSession.ts';

const h4Clock = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function h4WallTime(timestamp: number): number {
  const parts = h4Clock.formatToParts(timestamp);
  const part = (name: string) => Number(parts.find((item) => item.type === name)?.value);

  return Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
    part('second'),
  );
}

/** Match the backend's H4 New York wall-clock aggregation, including DST. */
export function candleEndMs(openMs: number, timeframe: Timeframe): number {
  const interval = TF_INTERVAL_MS[timeframe];
  let end = openMs + interval;
  if (timeframe === '4h') {
    const wallEnd = h4WallTime(openMs) + interval;
    for (let attempt = 0; attempt < 2; attempt++) {
      end += wallEnd - h4WallTime(end);
    }
  }

  return end;
}

/** No synthetic new bucket when the last visible bar is already closed. */
export function countdownEndMs({
  openMs,
  timeframe,
  timestamp,
  symbolInfo,
}: {
  openMs: number | null;
  timeframe: Timeframe;
  timestamp: number | null;
  symbolInfo?: Symbol;
}): number | null {
  if (openMs == null || timestamp == null || timestamp < openMs) {
    return null;
  }
  const end = candleEndMs(openMs, timeframe);
  if (timestamp >= end || !isMarketScheduledOpen(symbolInfo, timestamp)) {
    return null;
  }
  if (symbolInfo?.category?.toUpperCase() === 'CRYPTO') {
    return end;
  }
  // A final session candle can close before its nominal timeframe boundary.
  for (
    let candidate = (Math.floor(timestamp / 60_000) + 1) * 60_000;
    candidate < end;
    candidate += 60_000
  ) {
    if (!isMarketScheduledOpen(symbolInfo, candidate)) {
      return candidate;
    }
  }

  return end;
}
