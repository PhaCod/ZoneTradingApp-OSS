import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  placeQuickOrder,
  quickOrderTicket,
  registerQuickOrderTicket,
  resetQuickOrders,
  setQuickOrderPanelOpener,
} from '../../src/features/terminal/pages/trading/chart-quick-order/quickOrder.ts';
import { labelTextColor } from '../../src/features/terminal/lib/chart-plugins/drawing-tools/labelContrast.ts';

const request = { symbol: 'XAUUSD', side: 'BUY', kind: 'LIMIT', price: 3700 } as const;

describe('chart quick orders', () => {
  afterEach(() => {
    resetQuickOrders();
    vi.useRealTimers();
  });

  it('sends through the mounted ticket of that symbol', async () => {
    const place = vi.fn().mockResolvedValue(undefined);
    const off = registerQuickOrderTicket('XAUUSD', {
      place,
      settings: () => ({ quantity: '0.3', oneClick: false }),
    });
    expect(quickOrderTicket('XAUUSD')?.settings().quantity).toBe('0.3');
    await placeQuickOrder(request);
    expect(place).toHaveBeenCalledWith(request);
    off();
    expect(quickOrderTicket('XAUUSD')).toBeUndefined();
  });

  it('opens the order panel and waits for its ticket', async () => {
    vi.useFakeTimers();
    const place = vi.fn().mockResolvedValue(undefined);
    const open = vi.fn(() => {
      registerQuickOrderTicket('XAUUSD', {
        place,
        settings: () => ({ quantity: '1', oneClick: true }),
      });
    });
    setQuickOrderPanelOpener(open);
    const sent = placeQuickOrder(request);
    await vi.runAllTimersAsync();
    await sent;
    expect(open).toHaveBeenCalledOnce();
    expect(place).toHaveBeenCalledWith(request);
  });

  it('never sends without a ticket', async () => {
    await expect(placeQuickOrder(request)).rejects.toThrow('Open the order panel');
    vi.useFakeTimers();
    setQuickOrderPanelOpener(() => {});
    const sent = placeQuickOrder(request);
    const failed = expect(sent).rejects.toThrow('another symbol');
    await vi.advanceTimersByTimeAsync(9_000);
    await failed;
  });
});

describe('drawing label contrast', () => {
  it('keeps white text except on very light colours', () => {
    expect(labelTextColor('#ffffff')).not.toBe('#ffffff');
    expect(labelTextColor('#fff')).not.toBe('#ffffff');
    expect(labelTextColor('rgba(255, 255, 255, 1)')).not.toBe('#ffffff');
    expect(labelTextColor('#ffeb3b')).not.toBe('#ffffff');
    expect(labelTextColor('#2962ff')).toBe('#ffffff');
    expect(labelTextColor('#f0b90b')).toBe('#ffffff');
    expect(labelTextColor('#00bcd4')).toBe('#ffffff');
    expect(labelTextColor('#ffffff33')).toBe('#ffffff');
    expect(labelTextColor('not-a-colour')).toBe('#ffffff');
  });
});
