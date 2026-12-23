import { describe, expect, it } from 'vitest';
import { TickMarkType, type UTCTimestamp } from 'lightweight-charts';
import {
  chartTimeZoneOptions,
  chartUtcOffset,
  createChartTimeFormatters,
  normalizeChartTimeZone,
  resolveChartTimeZone,
} from '../../../../src/features/terminal/pages/trading/chartTimeZone.ts';

const time = (date: string) => (Date.parse(date) / 1000) as UTCTimestamp;
describe('chart time zones', () => {
  it('applies historical daylight saving across the repeated New York hour', () => {
    const format = createChartTimeFormatters('America/New_York', false);
    const before = time('2026-11-01T05:30:00Z');
    const after = time('2026-11-01T06:30:00Z');
    expect(format.tickMarkFormatter(before, TickMarkType.Time)).toBe('01:30');
    expect(format.tickMarkFormatter(after, TickMarkType.Time)).toBe('01:30');
    expect(chartUtcOffset('America/New_York', before * 1000)).toBe(-240);
    expect(chartUtcOffset('America/New_York', after * 1000)).toBe(-300);
    expect(format.timeFormatter(after)).toBe('01 Nov 2026, 01:30');
  });
  it('formats fixed fractional offsets, seconds and date rollovers without changing timestamps', () => {
    const candle = time('2026-01-01T23:59:04Z');
    const format = createChartTimeFormatters('UTC+5:45', true);
    expect(format.tickMarkFormatter(candle, TickMarkType.TimeWithSeconds)).toBe(
      '05:44:04',
    );
    expect(format.timeFormatter(candle)).toBe('02 Jan 2026, 05:44:04');
    expect(chartUtcOffset('UTC-3:30')).toBe(-210);
    expect(candle).toBe(time('2026-01-01T23:59:04Z'));
  });
  it('preserves BusinessDay dates instead of shifting them into the previous day', () => {
    const format = createChartTimeFormatters('America/Los_Angeles', false);
    expect(format.timeFormatter({ year: 2026, month: 1, day: 1 })).toBe('01 Jan 2026');
    expect(format.tickMarkFormatter('2026-01-01', TickMarkType.DayOfMonth)).toBe(
      '01 Jan',
    );
  });
  it('resolves exchange metadata and safely falls back for missing or invalid zones', () => {
    expect(resolveChartTimeZone('exchange', 'Asia/Tokyo')).toBe('Asia/Tokyo');
    expect(resolveChartTimeZone('exchange')).toBe('UTC');
    expect(resolveChartTimeZone('exchange', 'exchange')).toBe('UTC');
    for (const zone of ['bad/timezone', 'UTC+15', 'UTC-13', 'UTC+5:80', undefined]) {
      expect(normalizeChartTimeZone(zone)).toBe('UTC');
    }
  });
  it('offers UTC, exchange, major cities and the full UTC offset range including quarter hours', () => {
    const options = chartTimeZoneOptions(Date.parse('2026-01-15T00:00:00Z'));
    expect(new Set(options.map((item) => item.value)).size).toBe(options.length);
    for (const value of [
      'UTC',
      'exchange',
      'UTC-12',
      'UTC+14',
      'UTC+5:30',
      'UTC+5:45',
      'UTC+8:45',
      'UTC+12:45',
      'Asia/Ho_Chi_Minh',
      'America/New_York',
      'Europe/London',
    ]) {
      expect(options.some((item) => item.value === value)).toBe(true);
    }
    expect(options.find((item) => item.value === 'America/New_York')!.label).toBe(
      '(UTC-5) New York',
    );
    expect(options.find((item) => item.value === 'Asia/Bangkok')!.label).toBe(
      '(UTC+7) Bangkok',
    );
  });
});
