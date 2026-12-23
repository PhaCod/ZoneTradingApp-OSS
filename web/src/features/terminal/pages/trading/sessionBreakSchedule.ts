import type { SessionBreaksOptions } from '../../lib/chart-plugins/session-breaks/session-breaks.ts';
import { chartUtcOffset, resolveChartTimeZone } from './chartTimeZone.ts';

/** Trading-day boundaries belong to the market, independent of display time zone. */
export function sessionBreakSchedule({
  symbol,
  category,
  timeZone,
  openTime,
}: {
  symbol?: string;
  category?: string;
  timeZone?: string;
  openTime?: string | null;
}): Partial<SessionBreaksOptions> {
  const open = /^(\d{2}):([0-5]\d)(?::[0-5]\d)?$/.exec(openTime ?? '');
  if (open && Number(open[1]) < 24) {
    const zone = resolveChartTimeZone(timeZone ?? 'UTC');
    const minutes = Number(open[1]) * 60 + Number(open[2]);
    const fixed = /^UTC[+-]/.test(zone);

    return {
      sessionStart: 'exchange',
      timeZone: fixed ? 'UTC' : zone,
      openMinutes: fixed
        ? (((minutes - chartUtcOffset(zone)) % 1440) + 1440) % 1440
        : minutes,
    };
  }
  if (/crypto/i.test(category ?? '')) {
    return { sessionStart: 'utc-midnight' };
  }
  if (/stock|equit|share|etf|index|indices/i.test(category ?? '')) {
    return { sessionStart: 'ny-0930' };
  }
  const currency =
    '(?:USD|EUR|GBP|JPY|AUD|NZD|CAD|CHF|CNH|CNY|HKD|SGD|SEK|NOK|DKK|ZAR|MXN|TRY|PLN|HUF|CZK|XAU|XAG|XPT|XPD)';
  if (
    /forex|metal/i.test(category ?? '') ||
    new RegExp(`^${currency}${currency}(?:[._-]?[a-z0-9]+)?$`, 'i').test(symbol ?? '')
  ) {
    return { sessionStart: 'ny-1700' };
  }

  return { sessionStart: 'utc-midnight' };
}
