import { fireEvent } from '../../../hero-interactions.ts';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrderModifyDialog } from '../../../../src/features/terminal/components/trading-dialogs/order-modify-dialog/OrderModifyDialog.tsx';
import { PositionModifyDialog } from '../../../../src/features/terminal/components/trading-dialogs/position-modify-dialog/PositionModifyDialog.tsx';
import { saveSymbolPriceOffset } from '../../../../src/features/terminal/services/symbolPriceOffsets.ts';

const writes = vi.hoisted(() => ({
  modifyOrder: vi.fn().mockResolvedValue(null),
  modifyPosition: vi.fn().mockResolvedValue(null),
}));
vi.mock('../../../../src/features/terminal/services/api.ts', () => ({ api: writes }));
afterEach(() => {
  cleanup();
  saveSymbolPriceOffset('USSTEC', 0);
  vi.clearAllMocks();
});
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
describe('legacy order editing with chart prices', () => {
  it('shows shifted order fields and submits unchanged broker entry with converted smart brackets', async () => {
    saveSymbolPriceOffset('USSTEC', 25);
    render(
      <OrderModifyDialog
        order={{
          id: 'order',
          symbolName: 'USSTEC',
          side: 'BUY',
          type: 'LIMIT',
          quantity: 1,
          price: 19990,
          stopLoss: 19950,
          takeProfit: 20050,
        }}
        tick={{ bid: 20000, ask: 20000.25 }}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );
    expect(screen.getByLabelText('Order entry price')).toHaveValue(20015);
    change('Order take profit', '49');
    change('Order stop loss', '19960');
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() =>
      expect(writes.modifyOrder).toHaveBeenCalledWith('order', {
        price: 19990,
        takeProfit: 20024,
        stopLoss: 19935,
      }),
    );
  });
  it('converts position TP/SL while retaining broker-space risk and unchanged entry', async () => {
    saveSymbolPriceOffset('USSTEC', 25);
    render(
      <PositionModifyDialog
        position={{
          id: 'position',
          symbolName: 'USSTEC',
          side: 'LONG',
          quantity: 1,
          entryPrice: 19990,
          currentPrice: 20000,
          stopLoss: 19950,
          takeProfit: 20050,
          openedAt: new Date(1000).toISOString(),
          contractSize: 1,
        }}
        tick={{ bid: 20000, ask: 20000.25 }}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );
    expect(screen.getByLabelText('Position take profit')).toHaveValue(20075);
    change('Position take profit', '49');
    change('Position stop loss', '19960');
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() =>
      expect(writes.modifyPosition).toHaveBeenCalledWith('position', {
        takeProfit: 20024,
        stopLoss: 19935,
      }),
    );
  });
});
