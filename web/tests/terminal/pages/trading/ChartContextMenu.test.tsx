import { fireEvent } from '../../../hero-interactions.ts';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChartContextMenu } from '../../../../src/features/terminal/pages/trading/chart-context-menu/ChartContextMenu.tsx';

describe('chart context menu adjusted prices', () => {
  it('shows adjusted prices, passes the broker price and offers no order placement', () => {
    const alert = vi.fn();
    const copy = vi.fn();
    render(
      <ChartContextMenu
        x={10}
        y={10}
        price={100}
        priceOffset={25}
        pipDigits={2}
        symbol="USSTEC"
        drawingsCount={0}
        indicatorsCount={0}
        onClose={() => {}}
        onResetView={() => {}}
        onCopyPrice={copy}
        onAddAlert={alert}
        onOpenObjectTree={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    expect(screen.queryByRole('button', { name: /^(Buy|Sell) 1 / })).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Add alert on USSTEC at 125.00' }),
    );
    expect(alert).toHaveBeenCalledWith(100);
    fireEvent.click(screen.getByRole('button', { name: 'Copy price 125.00' }));
    expect(copy).toHaveBeenCalledWith(100);
  });
});

describe('chart context menu quick orders', () => {
  const base = {
    x: 10,
    y: 10,
    pipDigits: 2,
    symbol: 'XAUUSD',
    drawingsCount: 0,
    indicatorsCount: 0,
    onClose: () => {},
    onResetView: () => {},
    onCopyPrice: () => {},
    onOpenObjectTree: () => {},
    onOpenSettings: () => {},
  };

  it('offers the valid buy/sell pending order with the ticket lots', () => {
    const place = vi.fn();
    render(
      <ChartContextMenu
        {...base}
        price={95}
        quickOrder={{ bid: 99.9, ask: 100, lots: '0.25', oneClick: true, onPlace: place }}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: /^Buy limit 0\.25 XAUUSD @ 95\.00/ }),
    );
    expect(place).toHaveBeenCalledWith('BUY', 'LIMIT', 95);
    fireEvent.click(
      screen.getByRole('button', { name: /^Sell stop 0\.25 XAUUSD @ 95\.00/ }),
    );
    expect(place).toHaveBeenCalledWith('SELL', 'STOP', 95);
  });

  it('switches to buy stop / sell limit above the market', () => {
    render(
      <ChartContextMenu
        {...base}
        price={105}
        quickOrder={{
          bid: 99.9,
          ask: 100,
          lots: null,
          oneClick: false,
          onPlace: vi.fn(),
        }}
      />,
    );
    expect(
      screen.getByRole('button', { name: /^Buy stop XAUUSD @ 105\.00/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /^Sell limit XAUUSD @ 105\.00/ }),
    ).toBeTruthy();
  });

  it('compact price-scale menu shows only alert and order items', () => {
    render(
      <ChartContextMenu
        {...base}
        compact
        price={95}
        onAddAlert={vi.fn()}
        quickOrder={{ bid: 99.9, ask: 100, lots: '1', oneClick: false, onPlace: vi.fn() }}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Reset chart view' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Add alert on XAUUSD at 95.00' }),
    ).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(3);
  });
});
