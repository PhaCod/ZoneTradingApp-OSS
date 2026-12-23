import { TickMarkType, type Time } from 'lightweight-charts';

// IANA zones retain historical daylight-saving rules, unlike fixed UTC offsets.
const CITIES = `Pacific/Honolulu|Honolulu
America/Anchorage|Anchorage
America/Juneau|Juneau
America/Los_Angeles|Los Angeles
America/Phoenix|Phoenix
America/Vancouver|Vancouver
America/Denver|Denver
America/El_Salvador|San Salvador
America/Mexico_City|Mexico City
America/Bogota|Bogota
America/Chicago|Chicago
America/Lima|Lima
America/Caracas|Caracas
America/New_York|New York
America/Toronto|Toronto
America/Argentina/Buenos_Aires|Buenos Aires
America/Halifax|Halifax
America/Santiago|Santiago
America/Sao_Paulo|Sao Paulo
America/St_Johns|St. John's
Atlantic/Azores|Azores
Europe/Dublin|Dublin
Europe/Lisbon|Lisbon
Europe/London|London
Atlantic/Reykjavik|Reykjavik
Europe/Amsterdam|Amsterdam
Europe/Belgrade|Belgrade
Europe/Berlin|Berlin
Europe/Bratislava|Bratislava
Europe/Brussels|Brussels
Europe/Budapest|Budapest
Europe/Copenhagen|Copenhagen
Africa/Lagos|Lagos
Europe/Luxembourg|Luxembourg
Europe/Madrid|Madrid
Europe/Malta|Malta
Europe/Oslo|Oslo
Europe/Paris|Paris
Europe/Prague|Prague
Europe/Rome|Rome
Europe/Stockholm|Stockholm
Europe/Vienna|Vienna
Europe/Warsaw|Warsaw
Europe/Zurich|Zurich
Europe/Athens|Athens
Asia/Bahrain|Bahrain
Asia/Beirut|Beirut
Europe/Bucharest|Bucharest
Africa/Cairo|Cairo
Europe/Helsinki|Helsinki
Europe/Istanbul|Istanbul
Asia/Jerusalem|Jerusalem
Africa/Johannesburg|Johannesburg
Asia/Kuwait|Kuwait
Europe/Moscow|Moscow
Asia/Qatar|Qatar
Europe/Riga|Riga
Asia/Riyadh|Riyadh
Europe/Sofia|Sofia
Europe/Tallinn|Tallinn
Europe/Vilnius|Vilnius
Asia/Tehran|Tehran
Asia/Dubai|Dubai
Asia/Muscat|Muscat
Asia/Tbilisi|Tbilisi
Asia/Kabul|Kabul
Asia/Ashgabat|Ashgabat
Asia/Karachi|Karachi
Asia/Tashkent|Tashkent
Asia/Kolkata|Kolkata
Asia/Colombo|Colombo
Asia/Kathmandu|Kathmandu
Asia/Almaty|Almaty
Asia/Dhaka|Dhaka
Asia/Yangon|Yangon
Asia/Bangkok|Bangkok
Asia/Ho_Chi_Minh|Ho Chi Minh City
Asia/Jakarta|Jakarta
Asia/Chongqing|Chongqing
Asia/Hong_Kong|Hong Kong
Asia/Shanghai|Shanghai
Asia/Singapore|Singapore
Asia/Taipei|Taipei
Australia/Perth|Perth
Asia/Seoul|Seoul
Asia/Tokyo|Tokyo
Australia/Adelaide|Adelaide
Australia/Darwin|Darwin
Australia/Brisbane|Brisbane
Australia/Hobart|Hobart
Australia/Sydney|Sydney
Pacific/Guadalcanal|Solomon Islands
Pacific/Norfolk|Norfolk Island
Pacific/Auckland|Auckland
Pacific/Fiji|Fiji
Pacific/Chatham|Chatham Islands
Pacific/Tongatapu|Tongatapu
Pacific/Apia|Samoa
Pacific/Kiritimati|Kiritimati`
  .split('\n')
  .map((row) => {
    const [zone, city] = row.split('|');

    return { zone: zone!, city: city! };
  });

const fixedMinutes = [
  ...new Set([
    ...Array.from({ length: 27 }, (_, i) => (i - 12) * 60),
    -570,
    -210,
    210,
    270,
    330,
    345,
    390,
    525,
    570,
    630,
    765,
  ]),
].sort((a, b) => a - b);

function fixedOffset(zone: string): number | null {
  const match = /^UTC([+-])(\d{1,2})(?::([0-5]\d))?$/.exec(zone);
  if (!match) {
    return null;
  }
  const minutes =
    (Number(match[2]) * 60 + Number(match[3] ?? 0)) * (match[1] === '+' ? 1 : -1);

  return minutes >= -720 && minutes <= 840 ? minutes : null;
}

export function normalizeChartTimeZone(zone: unknown): string {
  if (typeof zone !== 'string') {
    return 'UTC';
  }
  if (zone === 'exchange' || zone === 'UTC' || fixedOffset(zone) !== null) {
    return zone;
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });

    return zone;
  } catch {
    return 'UTC';
  }
}

export function resolveChartTimeZone(zone: string, exchangeZone?: string): string {
  return zone === 'exchange'
    ? normalizeChartTimeZone(exchangeZone === 'exchange' ? 'UTC' : exchangeZone)
    : normalizeChartTimeZone(zone);
}

export function chartUtcOffset(zone: string, timestamp = Date.now()): number {
  const normalized = resolveChartTimeZone(zone);
  const fixed = fixedOffset(normalized);
  if (fixed !== null) {
    return fixed;
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: normalized,
    timeZoneName: 'longOffset',
  }).formatToParts(timestamp);
  const offset = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';

  return fixedOffset(offset.replace('GMT', 'UTC')) ?? 0;
}

export function utcOffsetLabel(minutes: number): string {
  if (!minutes) {
    return 'UTC';
  }
  const remainder = Math.abs(minutes) % 60;

  return `UTC${minutes < 0 ? '-' : '+'}${Math.floor(Math.abs(minutes) / 60)}${remainder ? `:${String(remainder).padStart(2, '0')}` : ''}`;
}

export function chartTimeZoneOptions(now = Date.now(), exchangeZone?: string) {
  const exchange = resolveChartTimeZone('exchange', exchangeZone);

  return [
    { value: 'UTC', label: 'UTC', group: 'Reference' },
    {
      value: 'exchange',
      label: `Exchange (${exchange})`,
      caption: 'Exchange',
      group: 'Reference',
    },
    ...CITIES.map(({ zone, city }) => {
      const offset = chartUtcOffset(zone, now);

      return {
        value: zone,
        label: `(${utcOffsetLabel(offset)}) ${city}`,
        group: 'Cities · daylight saving automatic',
        offset,
      };
    }).sort((a, b) => a.offset - b.offset || a.label.localeCompare(b.label)),
    ...fixedMinutes
      .filter((minutes) => minutes !== 0)
      .map((minutes) => ({
        value: utcOffsetLabel(minutes),
        label: utcOffsetLabel(minutes),
        group: 'Fixed UTC offsets',
      })),
  ];
}

export function createChartTimeFormatters(zone: string, seconds: boolean) {
  const resolved = resolveChartTimeZone(zone);
  const offset = fixedOffset(resolved);
  const timeZone = offset === null ? resolved : 'UTC';
  const dateOf = (time: Time): Date => {
    // BusinessDay is already a calendar date, rather than a UTC instant.
    if (typeof time === 'object') {
      return new Date(Date.UTC(time.year, time.month - 1, time.day));
    }
    if (typeof time === 'string') {
      return new Date(`${time}T00:00:00Z`);
    }

    return new Date(time * 1000 + (offset ?? 0) * 60_000);
  };
  const format = (options: Intl.DateTimeFormatOptions) => {
    const zoned = new Intl.DateTimeFormat('en-GB', {
      ...options,
      timeZone,
      hourCycle: 'h23',
    });
    const calendar = new Intl.DateTimeFormat('en-GB', {
      ...options,
      timeZone: 'UTC',
      hourCycle: 'h23',
    });

    return (time: Time) =>
      (typeof time === 'number' ? zoned : calendar).format(dateOf(time));
  };
  const full = format({
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    ...(seconds ? { second: '2-digit' } : {}),
  });
  const date = format({ year: 'numeric', month: 'short', day: '2-digit' });
  const ticks = {
    [TickMarkType.Year]: format({ year: 'numeric' }),
    [TickMarkType.Month]: format({ month: 'short' }),
    [TickMarkType.DayOfMonth]: format({ day: '2-digit', month: 'short' }),
    [TickMarkType.Time]: format({ hour: '2-digit', minute: '2-digit' }),
    [TickMarkType.TimeWithSeconds]: format({
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
  };

  return {
    timeFormatter: (time: Time) => (typeof time === 'number' ? full(time) : date(time)),
    tickMarkFormatter: (time: Time, type: TickMarkType) => ticks[type](time),
  };
}
