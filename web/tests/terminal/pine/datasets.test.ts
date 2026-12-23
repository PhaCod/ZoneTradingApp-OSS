import { expect, it, vi } from 'vitest';
import { loadPineDataset } from '../../../src/features/pine/runtime/datasets.ts';
import type { PineDataLoader } from '../../../src/features/pine/runtime/datasets.ts';
import { pineBars } from '../../../src/features/pine/runtime/bars.ts';
import { raidBars } from '../market-studies/fixtures.ts';

it('bounds replay observations, maps native intervals and never fetches arbitrary URLs', async () => {
  const bars = pineBars(raidBars);
  const last = bars.t.at(-1)!;
  const load = vi.fn(async () => [...raidBars, { ...raidBars[0]!, time: last + 6000 }]);
  const signal = new AbortController().signal;
  const result = await loadPineDataset(
    { key: 'XAUUSD|120', symbol: 'XAUUSD', sec: 120, tf: '2' },
    bars,
    load,
    signal,
    true,
  );
  expect(load).toHaveBeenCalledWith(
    'XAUUSD',
    '2m',
    10000,
    expect.objectContaining({ toMs: last * 1000 }),
    { signal },
  );
  expect(result?.t.every((time) => time + 120 <= last)).toBe(true);
  load.mockClear();
  expect(
    await loadPineDataset(
      { key: 'bad', symbol: 'https://example.com/secret', sec: 60, tf: '1' },
      bars,
      load,
      signal,
      false,
    ),
  ).toBeNull();
  expect(load).not.toHaveBeenCalled();
});

it('marks daily source resolution for calendar months instead of pretending a month is 30 days', async () => {
  const load = vi.fn<PineDataLoader>(async () => raidBars);
  const result = await loadPineDataset(
    { key: 'XAUUSD|2678400', symbol: 'XAUUSD', sec: 2678400, tf: 'M', kind: 'month' },
    pineBars(raidBars),
    load,
    new AbortController().signal,
    false,
  );
  expect(load.mock.calls[0]?.[1]).toBe('1d');
  expect(result?.srcSec).toBe(86400);
});
