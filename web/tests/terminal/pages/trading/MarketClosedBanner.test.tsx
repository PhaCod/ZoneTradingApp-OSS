import { fireEvent } from '../../../hero-interactions.ts';
import { storage as localStorage } from '../../../terminal-storage.ts';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Symbol } from '../../../../src/features/terminal/services/schemas.ts';
import { MarketClosedBanner } from '../../../../src/features/terminal/pages/trading/market-closed-banner/MarketClosedBanner.tsx';

vi.mock('../../../../src/features/terminal/services/store/store.tsx', () => ({
  useTradingStore: (select: (state: unknown) => unknown) => select({ ticks: {} }),
}));

const symbol = (name: string, category = 'FOREX') => ({ name, category }) as Symbol;
const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-24T12:00:00Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('dismissible market closed notice', () => {
  it('stays dismissed on rerenders and remounts of the same symbol/week', () => {
    const info = symbol('XAUUSD');
    const { rerender, unmount } = render(
      <MarketClosedBanner
        symbolInfo={info}
        chartLayout="1"
      />,
    );
    advance(10_000);
    expect(screen.getByRole('status')).toHaveTextContent('Market closed');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss market closed notice' }));
    advance(60_000);
    rerender(
      <MarketClosedBanner
        symbolInfo={{ ...info }}
        chartLayout="2-columns"
      />,
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    unmount();
    render(
      <MarketClosedBanner
        symbolInfo={info}
        chartLayout="1"
      />,
    );
    advance(10_000);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows again after switching to another closed symbol', () => {
    const { rerender } = render(
      <MarketClosedBanner
        symbolInfo={symbol('XAUUSD')}
        chartLayout="1"
      />,
    );
    advance(10_000);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss market closed notice' }));
    rerender(
      <MarketClosedBanner
        symbolInfo={symbol('EURUSD')}
        chartLayout="1"
      />,
    );
    expect(screen.getByRole('status')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss market closed notice' }));
    rerender(
      <MarketClosedBanner
        symbolInfo={symbol('BTCUSD', 'CRYPTO')}
        chartLayout="1"
      />,
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    rerender(
      <MarketClosedBanner
        symbolInfo={symbol('EURUSD')}
        chartLayout="1"
      />,
    );
    expect(screen.getByRole('status')).toBeVisible();
  });

  it('allows the notice to reappear in a new week while the same symbol is closed', () => {
    vi.setSystemTime(new Date('2026-10-25T23:59:40Z'));
    const info = {
      ...symbol('INDEX'),
      sessionTimezone: 'UTC',
      tradingHours: [{ dayOfWeek: 1, openTime: '09:00', closeTime: '17:00' }],
    };
    render(
      <MarketClosedBanner
        symbolInfo={info}
        chartLayout="1"
      />,
    );
    advance(10_000);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss market closed notice' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    advance(20_000);
    expect(screen.getByRole('status')).toHaveTextContent('Market closed');
  });

  it('keeps open markets and crypto free of the notice', () => {
    vi.setSystemTime(new Date('2026-10-26T12:00:00Z'));
    const { rerender } = render(
      <MarketClosedBanner
        symbolInfo={symbol('EURUSD')}
        chartLayout="1"
      />,
    );
    advance(10_000);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    vi.setSystemTime(new Date('2026-10-31T12:00:00Z'));
    rerender(
      <MarketClosedBanner
        symbolInfo={symbol('BTCUSD', 'CRYPTO')}
        chartLayout="1"
      />,
    );
    advance(1_000);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
