export type CalendarImpact = 'High' | 'Medium' | 'Low' | 'Holiday';
type Impact = CalendarImpact;

export interface ForexFactoryEvent {
  id: string;
  title: string;
  country: string;
  date: Date;
  impact: Impact;
  forecast?: string;
  previous?: string;
  url?: string;
}

function parseFeedDate(value: unknown): Date {
  const raw = String(value ?? '').trim();
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed;
  }
  const match = raw.match(/^(\d{2})-(\d{2})-(\d{4})\s+(\d{1,2}):(\d{2})(am|pm)$/i);
  if (!match) {
    return new Date(Number.NaN);
  }
  let hour = Number(match[4]);
  if (match[6]!.toLowerCase() === 'pm' && hour !== 12) {
    hour += 12;
  }
  if (match[6]!.toLowerCase() === 'am' && hour === 12) {
    hour = 0;
  }

  return new Date(
    Number(match[3]),
    Number(match[1]) - 1,
    Number(match[2]),
    hour,
    Number(match[5]),
  );
}

function normalizeImpact(value: unknown, title: string): Impact {
  const text = `${String(value ?? '')} ${title}`.toLowerCase();
  if (text.includes('holiday')) {
    return 'Holiday';
  }
  if (text.includes('high')) {
    return 'High';
  }
  if (text.includes('medium')) {
    return 'Medium';
  }

  return 'Low';
}

export function parseCalendarEvent(
  raw: unknown,
  index: number,
): ForexFactoryEvent | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const item = raw as Record<string, unknown>;
  const dateValue = item.date ?? item.datetime;
  const date = parseFeedDate(dateValue);
  const title = String(item.title ?? item.event ?? '').trim();
  const country = String(item.country ?? item.currency ?? '')
    .trim()
    .toUpperCase();
  if (!title || Number.isNaN(date.getTime())) {
    return null;
  }

  return {
    id: `${date.toISOString()}-${country}-${title}-${index}`,
    title,
    country,
    date,
    impact: normalizeImpact(item.impact, title),
    forecast: item.forecast == null ? undefined : String(item.forecast),
    previous: item.previous == null ? undefined : String(item.previous),
    url: typeof item.url === 'string' ? item.url : undefined,
  };
}
