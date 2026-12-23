import { fireEvent, userEvent } from '../../../hero-interactions.ts';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrderTicket } from '../../../../src/features/terminal/pages/trading/replay-order-ticket/ReplayOrderTicket.tsx';
import { OrderEditDialog } from '../../../../src/features/terminal/pages/trading/order-edit-dialog/OrderEditDialog.tsx';
import { TPLevelSettings } from '../../../../src/features/terminal/pages/trading/tp-level-settings/TPLevelSettings.tsx';
import { saveSymbolPriceOffset } from '../../../../src/features/terminal/services/symbolPriceOffsets.ts';
import type { ReplayOrder } from '../../../../src/features/terminal/services/replayBroker.ts';
import type { Symbol } from '../../../../src/features/terminal/services/schemas.ts';

const symbol: Symbol = {
  id: 'USSTEC',
  name: 'USSTEC',
  displayName: 'Nasdaq',
  category: 'INDEX',
  contractSize: 1,
  tickSize: 0.25,
  tickValue: 0.25,
  volumeMin: 0.01,
  volumeMax: 100,
  volumeStep: 0.01,
  marginPercent: 1,
  maxLeverage: 100,
  commission: 0,
  swapLong: 0,
  swapShort: 0,
  tradingHoursStart: null,
  tradingHoursEnd: null,
  isActive: true,
};
const item: ReplayOrder = {
  id: 'order',
  symbol: 'USSTEC',
  side: 'BUY',
  kind: 'LIMIT',
  quantity: 1,
  price: 19990,
  stopLoss: 19950,
  takeProfit: 20050,
  breakEvenTrigger: 20020,
  partialTakeProfits: [{ id: 'partial', price: 20040, quantity: 0.5 }],
  createdAt: 1000,
  instrument: {
    symbol: 'USSTEC',
    tickSize: 0.25,
    valuePerPrice: 1,
    minLot: 0.01,
    maxLot: 100,
    lotStep: 0.01,
  },
};
const change = (label: string, value: string | number) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value: String(value) } });
afterEach(() => {
  cleanup();
  saveSymbolPriceOffset('USSTEC', 0);
});

describe('order inputs in chart prices', () => {
  it.each([
    [25, 'BUY', 'STOP', 20024],
    [25, 'BUY', 'LIMIT', 19924],
    [25, 'SELL', 'STOP', 19924],
    [25, 'SELL', 'LIMIT', 20024],
    [-25, 'BUY', 'STOP', 20074],
    [-25, 'BUY', 'LIMIT', 19974],
    [-25, 'SELL', 'STOP', 19974],
    [-25, 'SELL', 'LIMIT', 20074],
  ] as const)(
    'converts offset %s %s %s smart entry, SL, TP and partial TP exactly once',
    async (offset, side, kind, entry) => {
      saveSymbolPriceOffset('USSTEC', offset);
      const submit = vi.fn().mockResolvedValue(null);
      render(
        <OrderTicket
          symbol="USSTEC"
          symbolInfo={symbol}
          execution={{
            quote: {
              symbol: 'USSTEC',
              bid: 19990,
              ask: 19990.25,
              timeMs: 1000,
              sequence: 0,
              last: 0,
              volume: 1,
            },
            ready: true,
            currency: 'USD',
            label: 'MT5',
            submit,
          }}
        />,
      );
      expect(screen.getByRole('button', { name: 'Buy side' })).toHaveTextContent(
        (19990.25 + offset).toFixed(2),
      );
      fireEvent.click(
        screen.getByRole('button', { name: side === 'BUY' ? 'Buy side' : 'Sell side' }),
      );
      fireEvent.click(screen.getByRole('button', { name: kind.toLowerCase() }));
      change('Replay entry price', '49');
      const sign = side === 'BUY' ? 1 : -1;
      change('Replay stop loss', entry - sign * 100 + offset);
      change('Replay take profit', entry + sign * 100 + offset);
      fireEvent.click(screen.getByRole('button', { name: 'Add TP' }));
      change('TP1 price', entry + sign * 50 + offset);
      expect(screen.getByLabelText('Resolved entry price')).toHaveTextContent(
        (entry + offset).toFixed(2),
      );
      expect(screen.getByText('At SL').parentElement).toHaveTextContent('-10.00 USD');
      fireEvent.click(
        screen.getByRole('button', { name: `Live ${side.toLowerCase()} USSTEC` }),
      );
      await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
      expect(submit.mock.calls[0]?.[0]).toMatchObject({
        kind,
        side,
        price: entry,
        stopLoss: entry - sign * 100,
        takeProfit: entry + sign * 100,
        partialTakeProfits: [{ price: entry + sign * 50 }],
      });
    },
  );

  it('keeps market execution at the quote, converts brackets, and rejects an unfilled partial TP with a negative offset', async () => {
    saveSymbolPriceOffset('USSTEC', -25);
    const submit = vi.fn().mockResolvedValue(null);
    render(
      <OrderTicket
        symbol="USSTEC"
        symbolInfo={symbol}
        execution={{
          quote: {
            symbol: 'USSTEC',
            bid: 20000,
            ask: 20000.25,
            timeMs: 1000,
            sequence: 0,
            last: 0,
            volume: 1,
          },
          ready: true,
          currency: 'USD',
          label: 'MT5',
          submit,
        }}
      />,
    );
    change('Replay stop loss', '19925');
    change('Replay take profit', '20025');
    fireEvent.click(screen.getByRole('button', { name: 'Add TP' }));
    fireEvent.click(screen.getByRole('button', { name: 'Live buy USSTEC' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Partial TP'),
    );
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove TP1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Live buy USSTEC' }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(submit.mock.calls[0]?.[0]).toMatchObject({
      kind: 'MARKET',
      price: undefined,
      stopLoss: 19950,
      takeProfit: 20050,
    });
  });

  it('opens edits in chart prices, preserves untouched levels and resolves modified smart brackets against the chart', async () => {
    saveSymbolPriceOffset('USSTEC', 25);
    const save = vi.fn().mockResolvedValue(null);
    render(
      <OrderEditDialog
        open
        item={item}
        pending
        referencePrice={20000}
        onOpenChange={() => {}}
        onSave={save}
      />,
    );
    expect(screen.getByLabelText('Entry price')).toHaveValue(20015);
    expect(screen.getByLabelText('Stop loss')).toHaveValue(19975);
    expect(screen.getByLabelText('TP 1 price')).toHaveValue(20065);
    change('Stop loss', '19960');
    change('Take profit', '49');
    change('BE trigger', '30');
    change('TP 1 price', '35');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[0]).toMatchObject({
      price: 19990,
      stopLoss: 19935,
      takeProfit: 20024,
      breakEvenTrigger: 20005,
      partialTakeProfits: [{ id: 'partial', price: 20010, quantity: 0.5 }],
    });
  });

  it('converts inline TP editing and keeps quantity controls in lots', async () => {
    const save = vi.fn().mockResolvedValue(null);
    const user = userEvent.setup();
    render(
      <TPLevelSettings
        item={item}
        price={20040}
        partialId="partial"
        referencePrice={20000}
        priceOffset={25}
        onApply={save}
      />,
    );
    await user.click(
      screen.getByRole('button', { name: 'Replay TP settings order partial' }),
    );
    expect(screen.getByLabelText('TP target price')).toHaveValue(20065);
    change('TP target price', '49');
    await user.click(screen.getByRole('button', { name: 'Save TP' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[0]).toMatchObject({
      partialTakeProfits: [{ id: 'partial', price: 20024, quantity: 0.5 }],
    });
  });

  it('clears ticket price drafts when the symbol offset changes and keeps the volume', () => {
    render(
      <OrderTicket
        symbol="USSTEC"
        symbolInfo={symbol}
      />,
    );
    change('Replay stop loss', 19900);
    change('USSTEC replay volume', 0.5);
    act(() => saveSymbolPriceOffset('USSTEC', 25));
    expect(screen.getByLabelText('Replay stop loss')).toHaveValue(null);
    expect(screen.getByLabelText('USSTEC replay volume')).toHaveValue(0.5);
  });

  it('quick lots set the volume within the symbol limits', () => {
    render(
      <OrderTicket
        symbol="USSTEC"
        symbolInfo={{ ...symbol, volumeMin: 0.1, volumeMax: 2 }}
      />,
    );
    const group = screen.getByRole('group', { name: 'Quick lots' });
    // Notches the symbol's limits allow, evenly spaced on the quick-lot bar.
    const marks = [...group.querySelectorAll('[data-slot="slider-mark"]')].map(
      (mark) => mark.textContent,
    );
    expect(marks).toEqual(['0.1', '0.25', '0.5', '1', '2']);
    const slider = within(group).getByRole('slider');
    // On the third notch.
    fireEvent.change(slider, { target: { value: '200' } });
    expect(screen.getByLabelText('USSTEC replay volume')).toHaveValue(0.5);
    expect(slider).toHaveAttribute('aria-valuetext', '0.5');
    // Between two notches: interpolated and snapped to the lot step.
    fireEvent.change(slider, { target: { value: '253' } });
    expect(screen.getByLabelText('USSTEC replay volume')).toHaveValue(0.77);
  });

  it('shows the broker symbol and server without changing the execution symbol', async () => {
    const qualifiedSymbol = 'mt5-win58i:XAUUSD';
    const sourceSymbol: Symbol = {
      ...symbol,
      id: qualifiedSymbol,
      name: 'XAUUSD',
      source: 'mt5-win58i',
      server: 'ICMarketsSC-Demo',
    };
    const submit = vi.fn().mockResolvedValue(null);
    render(
      <OrderTicket
        symbol={qualifiedSymbol}
        symbolInfo={sourceSymbol}
        execution={{
          quote: {
            symbol: qualifiedSymbol,
            bid: 2000,
            ask: 2000.1,
            timeMs: 1000,
            sequence: 0,
            last: 0,
            volume: 1,
          },
          ready: true,
          currency: 'USD',
          label: 'Paper trading',
          submit,
        }}
      />,
    );

    expect(document.querySelector('.ticket-symbol')).toHaveTextContent('XAUUSD');
    expect(screen.getByText('ICMarketsSC-Demo')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Paper buy XAUUSD' }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(submit.mock.calls[0]?.[0]).toMatchObject({
      instrument: { symbol: qualifiedSymbol },
    });
  });
});
