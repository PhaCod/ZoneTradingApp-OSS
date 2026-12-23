import {
  MismatchDirection,
  type CandlestickData,
  type DataChangedHandler,
  type ISeriesApi,
  type Time,
} from 'lightweight-charts';
import { describe, expect, it, vi } from 'vitest';
import { mirrorCloseSeries } from '../../../../src/features/terminal/pages/trading/lineSeries.ts';

describe('line chart data updates', () => {
  it('follows history, the current tick, new candles and replay rewinds without copying history per tick', () => {
    const bar = (time: number, close: number): CandlestickData<Time> => ({
      time: time as Time,
      open: 10,
      high: 100,
      low: 1,
      close,
    });
    let history = [bar(100, 11), bar(200, 12)];
    let onChange: DataChangedHandler = () => {};
    const candles = {
      data: vi.fn(() => history),
      dataByIndex: vi.fn(() => history[history.length - 1] ?? null),
      subscribeDataChanged: vi.fn((handler: DataChangedHandler) => {
        onChange = handler;
      }),
      unsubscribeDataChanged: vi.fn(),
    };
    const line = { setData: vi.fn(), update: vi.fn() };
    const stop = mirrorCloseSeries(
      candles as unknown as ISeriesApi<'Candlestick'>,
      line as unknown as ISeriesApi<'Line'>,
    );
    expect(line.setData).toHaveBeenLastCalledWith([
      { time: 100, value: 11 },
      { time: 200, value: 12 },
    ]);
    history[1] = bar(200, 15);
    onChange('update');
    expect(line.update).toHaveBeenLastCalledWith({ time: 200, value: 15 });
    history.push(bar(300, 16));
    onChange('update');
    expect(line.update).toHaveBeenLastCalledWith({ time: 300, value: 16 });
    expect(candles.data).toHaveBeenCalledTimes(1);
    expect(candles.dataByIndex).toHaveBeenLastCalledWith(
      Number.MAX_SAFE_INTEGER,
      MismatchDirection.NearestLeft,
    );
    history = [bar(50, 9), bar(100, 11)];
    onChange('full');
    expect(line.setData).toHaveBeenLastCalledWith([
      { time: 50, value: 9 },
      { time: 100, value: 11 },
    ]);
    history = [];
    onChange('full');
    expect(line.setData).toHaveBeenLastCalledWith([]);
    stop();
    expect(candles.unsubscribeDataChanged).toHaveBeenCalledWith(onChange);
  });
});
