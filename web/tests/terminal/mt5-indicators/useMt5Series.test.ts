import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  subscribeMt5Indicator: vi.fn(),
  readMt5Indicator: vi.fn(),
  unsubscribeMt5Indicator: vi.fn(),
}));
vi.mock('../../../src/features/mt5-indicators/model/api.ts', () => api);
vi.mock('../../../src/features/mt5-indicators/model/series.ts', () => ({
  mergePayload: (_current: unknown, payload: { seq: number; times: number[] }) => ({
    seq: payload.seq,
    times: payload.times,
  }),
}));

import { useMt5Series } from '../../../src/features/mt5-indicators/components/mt5-indicators/useMt5Series.ts';

const never = () => new Promise(() => undefined);

describe('useMt5Series', () => {
  afterEach(() => vi.clearAllMocks());

  it('keeps the drawn series while a longer history loads, clears it for a new symbol', async () => {
    api.unsubscribeMt5Indicator.mockResolvedValue(undefined);
    api.subscribeMt5Indicator
      .mockResolvedValueOnce({ id: 'sub-1' })
      .mockResolvedValue({ id: 'sub-2' });
    const answers: Record<string, unknown[]> = {
      'sub-1': [{ state: 'ok', seq: 1, times: [1, 2, 3] }],
      'sub-2': [{ state: 'ok', seq: 2, times: [3] }],
    };
    api.readMt5Indicator.mockImplementation((id: string) =>
      answers[id]?.length ? Promise.resolve(answers[id]!.shift()) : never(),
    );
    const request = (bars: number, symbol = 'XAUUSD') => ({
      library: 'lib',
      symbol,
      minutes: 15,
      values: {},
      bars,
      enabled: true,
    });
    const { result, rerender } = renderHook((props) => useMt5Series(props), {
      initialProps: request(1000),
    });
    await waitFor(() => expect(result.current.series).toMatchObject({ seq: 1 }));

    rerender(request(2000));
    await waitFor(() => expect(api.readMt5Indicator).toHaveBeenCalledTimes(4));
    // The deeper subscription's first, shorter answer does not replace the drawing.
    expect(result.current.series).toMatchObject({ seq: 1 });
    expect(result.current.status.kind).toBe('ready');

    rerender(request(2000, 'EURUSD'));
    await act(async () => undefined);
    expect(result.current.series).toBeNull();
    expect(result.current.status.kind).toBe('loading');
  });
});
