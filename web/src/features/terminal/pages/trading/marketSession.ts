import type { Symbol } from '../../services/schemas.ts';

const zoneFormatters = new Map<string, Intl.DateTimeFormat>();

export interface TradingHours {
  dayOfWeek: number;
  openTime: string;
  closeTime: string;
}

const DAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function getTimeInZone(date: Date, timezone: string): { day: number; time: string } {
  let formatter = zoneFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    zoneFormatters.set(timezone, formatter);
  }
  const parts = formatter.formatToParts(date);
  const day =
    DAY_MAP[parts.find((p) => p.type === 'weekday')?.value ?? ''] ?? date.getUTCDay();
  const h = parts.find((p) => p.type === 'hour')?.value?.padStart(2, '0') ?? '00';
  const m = parts.find((p) => p.type === 'minute')?.value?.padStart(2, '0') ?? '00';

  return { day, time: `${h}:${m}` };
}

export function isInWindow(windows: TradingHours[], tz: string, date: Date): boolean {
  const { day: currentDay, time: currentTime } = getTimeInZone(date, tz);
  for (const w of windows) {
    const crossesMidnight = w.closeTime <= w.openTime;
    if (crossesMidnight) {
      if (w.dayOfWeek === currentDay && currentTime >= w.openTime) {
        return true;
      }
      const prev = (currentDay + 6) % 7;
      if (w.dayOfWeek === prev && currentTime < w.closeTime) {
        return true;
      }
    } else {
      if (
        w.dayOfWeek === currentDay &&
        currentTime >= w.openTime &&
        (w.closeTime === '24:00' || currentTime < w.closeTime)
      ) {
        return true;
      }
    }
  }

  return false;
}

// Default forex hours (UTC) used when no tradingHours configured.
// Standard FX week: opens Sunday 22:00 UTC (Sydney), closes Friday 22:00 UTC (NY close).
export function isForexDefaultOpen(date: Date): boolean {
  const day = date.getUTCDay();
  const hour = date.getUTCHours();
  if (day === 6) {
    return false;
  } // Saturday — always closed
  if (day === 0 && hour < 22) {
    return false;
  } // Sunday before 22:00 UTC
  if (day === 5 && hour >= 22) {
    return false;
  } // Friday from 22:00 UTC

  return true;
}

export function isMarketScheduledOpen(
  symbolInfo: Symbol | undefined,
  timestamp: number,
): boolean {
  if (symbolInfo?.category?.toUpperCase() === 'CRYPTO') {
    return true;
  }
  const extra = symbolInfo as
    (Symbol & { tradingHours?: TradingHours[]; sessionTimezone?: string }) | undefined;

  return extra?.tradingHours?.length
    ? isInWindow(extra.tradingHours, extra.sessionTimezone ?? 'UTC', new Date(timestamp))
    : isForexDefaultOpen(new Date(timestamp));
}
