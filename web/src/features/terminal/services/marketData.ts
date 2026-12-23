import { fetchMarket } from '../../market-data/marketRoutes.ts';
import { parseCalendarEvent } from './calendarEvents.ts';
import { getForexFactoryCalendar } from './forexFactoryCalendar.ts';

export async function getMarketHealth() {
  const response = await fetchMarket('health');
  if (!response.ok) {
    throw new Error(`Market connection check failed (${response.status}).`);
  }
  const health = (await response.json()) as {
    ok: boolean;
    connected: boolean;
    tickAvailable: boolean;
  };

  return {
    adapter: {
      status: health.ok && health.connected ? 'available' : 'unavailable',
      reason: health.connected ? undefined : 'The broker terminal is disconnected',
    },
    lastTickAgeMs: health.tickAvailable ? undefined : -1,
  };
}

/** The chart markers and news panel consume the same real calendar feed and cache. */
export async function getEconomicEvents(
  currencies: string[] = [],
  from?: string,
  to?: string,
) {
  const start = from ? Date.parse(from) : Date.now() - 14 * 86400000;
  const end = to ? Date.parse(to) + 86400000 - 1 : Date.now() + 14 * 86400000;
  const feed = await getForexFactoryCalendar({ from: start, to: end });

  return feed.events.flatMap((raw, index) => {
    const event = parseCalendarEvent(raw, index);
    if (
      !event ||
      event.impact === 'Holiday' ||
      (currencies.length && !currencies.includes(event.country))
    ) {
      return [];
    }

    return [
      {
        id: event.id,
        time: event.date.toISOString(),
        currency: event.country,
        country: event.country,
        impact: event.impact.toLowerCase() as 'high' | 'medium' | 'low',
        event: event.title,
        forecast: event.forecast,
        previous: event.previous,
      },
    ];
  });
}
