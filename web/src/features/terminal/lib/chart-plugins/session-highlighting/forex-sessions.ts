/**
 * DST-correct forex trading sessions. Each window is defined in the market's own
 * civil time, so London/New York shift automatically with daylight saving time.
 */
export type ForexSessionId = 'asia' | 'london' | 'newYork';

export interface ForexSessionWindow {
  id: ForexSessionId;
  timeZone: string;
  /** Local start hour, inclusive. */
  startHour: number;
  /** Local end hour, exclusive. */
  endHour: number;
}

export const FOREX_SESSIONS: readonly ForexSessionWindow[] = [
  { id: 'asia', timeZone: 'Asia/Tokyo', startHour: 9, endHour: 18 },
  { id: 'london', timeZone: 'Europe/London', startHour: 8, endHour: 17 },
  { id: 'newYork', timeZone: 'America/New_York', startHour: 8, endHour: 17 },
];

const HOUR_MS = 3_600_000;
const hourFormatters = new Map<string, Intl.DateTimeFormat>();

function localHourAndWeekday(utcMs: number, timeZone: string): [number, number] {
  let formatter = hourFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      weekday: 'short',
      hourCycle: 'h23',
    });
    hourFormatters.set(timeZone, formatter);
  }
  let hour = 0;
  let weekday = 0;
  for (const part of formatter.formatToParts(new Date(utcMs))) {
    if (part.type === 'hour') {
      hour = Number(part.value) % 24;
    } else if (part.type === 'weekday') {
      weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(part.value);
    }
  }

  return [hour, weekday];
}

/** Bounded per-UTC-hour cache: every session boundary falls on a whole UTC hour. */
const sessionCache = new Map<number, readonly ForexSessionId[]>();
const MAX_CACHE = 20_000;

/** Sessions open at a UTC instant (weekends in the market's own zone are closed). */
export function forexSessionsAt(utcMs: number): readonly ForexSessionId[] {
  const hourKey = Math.floor(utcMs / HOUR_MS);
  const cached = sessionCache.get(hourKey);
  if (cached) {
    return cached;
  }
  const active = FOREX_SESSIONS.filter((session) => {
    const [hour, weekday] = localHourAndWeekday(hourKey * HOUR_MS, session.timeZone);
    if (weekday === 0 || weekday === 6) {
      return false;
    }

    return hour >= session.startHour && hour < session.endHour;
  }).map((session) => session.id);
  if (sessionCache.size >= MAX_CACHE) {
    sessionCache.clear();
  }
  sessionCache.set(hourKey, active);

  return active;
}

const SESSION_RGB: Record<ForexSessionId, string> = {
  asia: '255, 193, 7',
  london: '33, 150, 243',
  newYork: '239, 83, 80',
};
const OVERLAP_RGB = {
  asiaLondon: '0, 188, 160',
  londonNewYork: '156, 39, 176',
};

/** Background tint for a bar; overlaps get their own, slightly stronger colour. */
export function forexSessionColor(
  sessions: readonly ForexSessionId[],
  isDark: boolean,
): string {
  const alpha = isDark ? 0.07 : 0.08;
  const overlapAlpha = isDark ? 0.1 : 0.11;
  if (sessions.includes('london') && sessions.includes('newYork')) {
    return `rgba(${OVERLAP_RGB.londonNewYork}, ${overlapAlpha})`;
  }
  if (sessions.includes('asia') && sessions.includes('london')) {
    return `rgba(${OVERLAP_RGB.asiaLondon}, ${overlapAlpha})`;
  }
  const single = sessions[0];

  return single ? `rgba(${SESSION_RGB[single]}, ${alpha})` : 'transparent';
}

/** Session tint for intraday bar times (seconds); daily and higher bars return null. */
export function createForexSessionHighlighter(
  intervalMs: number,
  isDark: boolean,
): ((time: unknown) => string) | null {
  if (!(intervalMs > 0) || intervalMs >= 86_400_000) {
    return null;
  }

  return (time: unknown) =>
    typeof time === 'number'
      ? forexSessionColor(forexSessionsAt(time * 1000), isDark)
      : 'transparent';
}
