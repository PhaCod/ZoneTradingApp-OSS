import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveOrderTicket } from '../../src/features/terminal/pages/trading/live-order-ticket/LiveOrderTicket.tsx';
import {
  placeQuickOrder,
  registerQuickOrderTicket,
  resetQuickOrders,
} from '../../src/features/terminal/pages/trading/chart-quick-order/quickOrder.ts';
import {
  applyLiveSnapshot,
  useLiveTradingStore,
  type LiveSnapshot,
} from '../../src/features/terminal/services/liveTrading.ts';
import { useTradingStore } from '../../src/features/terminal/services/store/store.tsx';
import type { Symbol } from '../../src/features/terminal/services/schemas.ts';

const btcSymbol: Symbol = {
  id: 'binance:BTCUSDT',
  name: 'BTCUSDT',
  source: 'binance',
  displayName: 'Bitcoin / USDT',
  category: 'CRYPTO',
  contractSize: 1,
  tickSize: 0.01,
  tickValue: 1,
  volumeMin: 0.001,
  volumeMax: 1000,
  volumeStep: 0.001,
  marginPercent: 1,
  maxLeverage: 1,
  commission: 0,
  swapLong: 0,
  swapShort: 0,
  tradingHoursStart: null,
  tradingHoursEnd: null,
  isActive: true,
};

const hpgSymbol: Symbol = {
  ...btcSymbol,
  id: 'vn-stock:HPG',
  name: 'HPG',
  source: 'vn-stock',
  displayName: 'Hoa Phat Group',
  category: 'EQUITY',
};

const paperSnapshot = (): LiveSnapshot => ({
  mode: 'paper',
  liveAllowed: true,
  eventType: 'TradingSnapshot',
  asOf: Date.now(),
  account: {
    login: 1,
    server: 'ZoneTrading Paper',
    company: 'ZoneTrading',
    brokerLogoUrl: null,
    tradeMode: 0,
    currency: 'USD',
    balance: 100000,
    equity: 100000,
    margin: 0,
    freeMargin: 100000,
    tradingAllowed: true,
  },
  positions: [],
  orders: [],
});

const liveSnapshot = (): LiveSnapshot => ({
  ...paperSnapshot(),
  mode: 'live',
  account: {
    ...paperSnapshot().account,
    login: 42,
    server: 'Multi-Broker Live',
    tradeMode: 2,
  },
});

describe('Issue #90 chart multi-broker order ticket & quick order', () => {
  beforeEach(() => {
    useLiveTradingStore.setState({
      mode: 'paper',
      liveAllowed: false,
      account: null,
      identity: null,
      positions: [],
      chartPositions: [],
      orders: [],
      error: null,
      sampledAt: 0,
      lastSeen: 0,
    });
    useTradingStore.setState({
      isReplaying: false,
      symbols: [btcSymbol, hpgSymbol],
      ticks: {
        'binance:BTCUSDT': {
          bid: 65000,
          ask: 65010,
          timestamp: Date.now(),
          bidFmt: '65000.00',
          askFmt: '65010.00',
        },
        'vn-stock:HPG': {
          bid: 26500,
          ask: 26500,
          timestamp: Date.now(),
          bidFmt: '26500',
          askFmt: '26500',
        },
      },
    });
  });

  afterEach(() => {
    cleanup();
    resetQuickOrders();
  });

  it('renders Paper (Virtual) execution target badge by default for non-MT5 symbols', () => {
    applyLiveSnapshot(paperSnapshot());
    render(
      <LiveOrderTicket
        symbol="binance:BTCUSDT"
        symbolInfo={btcSymbol}
      />,
    );
    const badge = screen.getByTestId('execution-target-badge');
    expect(badge.textContent).toContain('Paper (Virtual)');
    expect(screen.getByRole('button', { name: 'Paper buy binance:BTCUSDT' })).toBeEnabled();
  });

  it('shows connected broker label (Binance Spot / DNSE) in live mode', () => {
    applyLiveSnapshot(liveSnapshot());
    const { rerender } = render(
      <LiveOrderTicket
        symbol="binance:BTCUSDT"
        symbolInfo={btcSymbol}
        connectedBrokers={[{ providerId: 'binance', label: 'Binance Spot', connected: true }]}
      />,
    );
    expect(screen.getByTestId('execution-target-badge').textContent).toContain('Binance Spot');
    expect(screen.getByRole('button', { name: 'Live buy binance:BTCUSDT' })).toBeEnabled();

    rerender(
      <LiveOrderTicket
        symbol="vn-stock:HPG"
        symbolInfo={hpgSymbol}
        connectedBrokers={[{ providerId: 'vn-dnse', label: 'DNSE', connected: true }]}
      />,
    );
    expect(screen.getByTestId('execution-target-badge').textContent).toContain('DNSE');
    expect(screen.getByRole('button', { name: 'Live buy vn-stock:HPG' })).toBeEnabled();
  });

  it('routes chart quick-order cleanly for non-MT5 source + symbol pairs', async () => {
    const place = vi.fn().mockResolvedValue(undefined);
    const off = registerQuickOrderTicket('binance:BTCUSDT', {
      place,
      settings: () => ({ quantity: '0.05', oneClick: false }),
    });

    await placeQuickOrder({
      symbol: 'BTCUSDT',
      source: 'binance',
      side: 'BUY',
      kind: 'LIMIT',
      price: 64500,
    });

    expect(place).toHaveBeenCalledWith({
      symbol: 'binance:BTCUSDT',
      source: 'binance',
      side: 'BUY',
      kind: 'LIMIT',
      price: 64500,
    });
    off();
  });
});
