import { marketRequestInit } from '../../market-data/marketRoutes.ts';

export type NewsUnavailableReason = 'future' | 'unreachable' | 'http' | 'invalid';
/** A Forex Factory source week (Sunday, YYYY-MM-DD, New York) that did not load. */
export type NewsUnavailableWeek = { week: string; reason: NewsUnavailableReason };
export type NewsCalendarFeed = {
  events: unknown[];
  warning?: string;
  unavailableWeeks?: NewsUnavailableWeek[];
};
export type NewsCalendarRange = { from: number; to: number };
const feeds = new Map<string, { expiresAt: number; value: NewsCalendarFeed }>();
const requests = new Map<string, Promise<NewsCalendarFeed>>();
const CACHE_MS = 5 * 60_000;
// Incomplete calendars are reused briefly so publication/recovery shows up soon.
const NOTE_CACHE_MS = 60_000;
const REASONS = new Set<string>(['future', 'unreachable', 'http', 'invalid']);

function unavailableWeeks(value: unknown): NewsUnavailableWeek[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const weeks = value.filter(
    (item): item is NewsUnavailableWeek =>
      Boolean(item) &&
      typeof item === 'object' &&
      typeof item.week === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(item.week) &&
      REASONS.has(item.reason),
  );

  return weeks.length ? weeks.map(({ week, reason }) => ({ week, reason })) : undefined;
}

export function getForexFactoryCalendar(
  range: NewsCalendarRange,
  refresh = false,
): Promise<NewsCalendarFeed> {
  const key = `${range.from}:${range.to}`;
  const cached = feeds.get(key);
  if (!refresh && cached && cached.expiresAt > Date.now()) {
    return Promise.resolve(cached.value);
  }
  const existing = requests.get(key);
  if (existing) {
    return existing;
  }
  const params = new URLSearchParams({ from: String(range.from), to: String(range.to) });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  const request = fetch(
    `/api/market/forex-factory?${params}`,
    marketRequestInit({
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: controller.signal,
    }),
  )
    .then(async (response) => {
      const payload: unknown = await response.json();
      if (!response.ok) {
        const detail =
          payload && typeof payload === 'object' && 'detail' in payload
            ? String(payload.detail)
            : `Forex Factory returned HTTP ${response.status}`;
        throw new Error(detail);
      }
      const raw: NewsCalendarFeed = Array.isArray(payload)
        ? { events: payload }
        : (payload as NewsCalendarFeed);
      if (!raw || !Array.isArray(raw.events)) {
        throw new Error('Forex Factory returned an invalid calendar format');
      }
      const weeks = unavailableWeeks(raw.unavailableWeeks);
      const value: NewsCalendarFeed = {
        events: raw.events,
        ...(typeof raw.warning === 'string' && raw.warning
          ? { warning: raw.warning }
          : {}),
        ...(weeks ? { unavailableWeeks: weeks } : {}),
      };
      if (!value.warning) {
        const lifetime = value.unavailableWeeks ? NOTE_CACHE_MS : CACHE_MS;
        feeds.set(key, { expiresAt: Date.now() + lifetime, value });
      }
      for (const [name, item] of feeds) {
        if (item.expiresAt <= Date.now()) {
          feeds.delete(name);
        }
      }
      while (feeds.size > 24) {
        feeds.delete(feeds.keys().next().value!);
      }

      return value;
    })
    .finally(() => {
      clearTimeout(timer);
      requests.delete(key);
    });
  requests.set(key, request);

  return request;
}

export function clearForexFactoryCalendarCache(): void {
  feeds.clear();
}
