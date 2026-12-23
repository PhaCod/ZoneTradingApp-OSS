import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Symbol } from '../../../../src/features/terminal/services/schemas.ts';
import {
  candleEndMs,
  countdownEndMs,
} from '../../../../src/features/terminal/pages/trading/candleCountdown.ts';
import { useCandleCountdown } from '../../../../src/features/terminal/pages/trading/useCandleCountdown.ts';
import { isMarketScheduledOpen } from '../../../../src/features/terminal/pages/trading/marketSession.ts';

const at = (value: string) => new Date(value).getTime();
const forex = { category: 'FOREX' } as Symbol;
const crypto = { category: 'CRYPTO' } as Symbol;
const props = () => ({
  openMs: at('2026-10-26T09:00:00Z'),
  timeframe: '5m' as const,
  isReplaying: false,
  cursor: null as number | null,
  symbolInfo: forex,
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-26T09:03:00Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('candle close countdown', () => {
  it('uses live time and stops when its actual displayed bar expires', () => {
    const input = props();
    const { result, rerender } = renderHook(useCandleCountdown, { initialProps: input });
    expect(result.current).toBe('2:00');
    act(() => vi.advanceTimersByTime(10_000));
    expect(result.current).toBe('1:50');
    act(() => vi.advanceTimersByTime(120_000));
    expect(result.current).toBe('');
    rerender({ ...input, openMs: at('2026-10-26T09:05:00Z') });
    expect(result.current).toBe('4:50');
  });

  it('uses replay time, stays still when paused, and follows Next and rewind', () => {
    vi.setSystemTime(new Date('2026-10-25T12:00:00Z')); // Live market is closed.
    const input = { ...props(), isReplaying: true, cursor: at('2026-10-26T09:02:30Z') };
    const { result, rerender } = renderHook(useCandleCountdown, { initialProps: input });
    expect(result.current).toBe('2:30');
    act(() => vi.advanceTimersByTime(30_000));
    expect(result.current).toBe('2:30');
    rerender({ ...input, cursor: input.cursor + 30_000 });
    expect(result.current).toBe('2:00');
    rerender({ ...input, cursor: input.cursor - 10_000 });
    expect(result.current).toBe('2:40');
  });

  it("uses the candle's own opening time instead of the wall-clock modulo", () => {
    const { result } = renderHook(() =>
      useCandleCountdown({ ...props(), openMs: at('2026-10-26T09:02:00Z') }),
    );
    expect(result.current).toBe('4:00');
  });

  it('stops at a weekend session close, even inside a larger timeframe', () => {
    vi.setSystemTime(new Date('2026-10-30T21:59:00Z'));
    const { result } = renderHook(() =>
      useCandleCountdown({
        ...props(),
        openMs: at('2026-10-30T21:00:00Z'),
        timeframe: '4h',
      }),
    );
    expect(result.current).toBe('1:00');
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current).toBe('');
  });

  it('hides a historical weekend countdown but keeps crypto counting', () => {
    const input = {
      ...props(),
      openMs: at('2026-10-24T10:00:00Z'),
      isReplaying: true,
      cursor: at('2026-10-24T10:02:00Z'),
    };
    const { result, rerender } = renderHook(useCandleCountdown, { initialProps: input });
    expect(result.current).toBe('');
    rerender({ ...input, symbolInfo: crypto });
    expect(result.current).toBe('3:00');
  });

  it('respects configured overnight sessions and their timezone', () => {
    const symbol = {
      ...forex,
      sessionTimezone: 'Asia/Bangkok',
      tradingHours: [{ dayOfWeek: 1, openTime: '22:00', closeTime: '02:00' }],
    };
    expect(isMarketScheduledOpen(symbol, at('2026-10-26T18:00:00Z'))).toBe(true);
    expect(isMarketScheduledOpen(symbol, at('2026-10-26T19:00:00Z'))).toBe(false);
    expect(
      countdownEndMs({
        openMs: at('2026-10-26T18:00:00Z'),
        timeframe: '4h',
        timestamp: at('2026-10-26T18:30:00Z'),
        symbolInfo: symbol,
      }),
    ).toBe(at('2026-10-26T19:00:00Z'));
  });

  it('matches H4 candle boundaries through New York DST changes', () => {
    expect(candleEndMs(at('2026-03-08T06:00:00Z'), '4h')).toBe(
      at('2026-03-08T09:00:00Z'),
    );
    expect(candleEndMs(at('2026-11-01T05:00:00Z'), '4h')).toBe(
      at('2026-11-01T10:00:00Z'),
    );
  });
});
