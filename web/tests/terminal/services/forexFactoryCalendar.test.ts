import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sessionStore } from '../../../src/features/auth/session.ts';
import {
  clearForexFactoryCalendarCache,
  getForexFactoryCalendar,
} from '../../../src/features/terminal/services/forexFactoryCalendar.ts';
const range = { from: 1000, to: 2000 };
beforeEach(clearForexFactoryCalendarCache);
afterEach(() => vi.unstubAllGlobals());
it('authenticates calendar reads when guests are disabled', async () => {
  const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => ({
    ok: new Headers(init?.headers).get('Authorization') === 'Bearer test-news-token',
    json: async () => [],
  }));
  vi.stubGlobal('fetch', fetcher);
  sessionStore.set({
    accessToken: 'test-news-token',
    refreshToken: 'test-refresh',
    user: { id: 'news-reader', email: 'news@example.test' },
  });
  try {
    await expect(getForexFactoryCalendar(range)).resolves.toEqual({ events: [] });
  } finally {
    sessionStore.set(null);
  }
});
it('coalesces matching requests and caches each date range separately', async () => {
  const fetcher = vi.fn(async () => ({ ok: true, json: async () => [] }));
  vi.stubGlobal('fetch', fetcher);
  await Promise.all([getForexFactoryCalendar(range), getForexFactoryCalendar(range)]);
  await getForexFactoryCalendar(range);
  expect(fetcher).toHaveBeenCalledOnce();
  await getForexFactoryCalendar({ from: 2000, to: 3000 });
  expect(fetcher).toHaveBeenCalledTimes(2);
  await getForexFactoryCalendar(range, true);
  expect(fetcher).toHaveBeenCalledTimes(3);
});
it('does not cache source failures or partial responses as complete calendars', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, json: async () => ({ detail: 'HTTP 403' }) })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ events: [], warning: 'A week is missing' }),
    })
    .mockResolvedValue({ ok: true, json: async () => [] });
  vi.stubGlobal('fetch', fetcher);
  await expect(getForexFactoryCalendar(range)).rejects.toThrow('HTTP 403');
  expect((await getForexFactoryCalendar(range)).warning).toBe('A week is missing');
  await getForexFactoryCalendar(range);
  expect(fetcher).toHaveBeenCalledTimes(3);
});
it('keeps valid unavailable weeks and caches calendars with notes only briefly', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const fetcher = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        events: [],
        unavailableWeeks: [
          { week: '2026-12-06', reason: 'future', extra: 'ignored' },
          { week: 'bad', reason: 'future' },
          { week: '2026-11-29', reason: 'other' },
        ],
      }),
    }));
    vi.stubGlobal('fetch', fetcher);
    expect((await getForexFactoryCalendar(range)).unavailableWeeks).toEqual([
      { week: '2026-12-06', reason: 'future' },
    ]);
    await getForexFactoryCalendar(range);
    expect(fetcher).toHaveBeenCalledOnce();
    vi.setSystemTime(Date.now() + 61_000);
    await getForexFactoryCalendar(range);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
