import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getEconomicEvents,
  getMarketHealth,
} from '../../../src/features/terminal/services/marketData.ts';

afterEach(() => vi.unstubAllGlobals());

describe('Core market adapters', () => {
  it('reports the actual broker health rather than unconditional success', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ ok: false, connected: false, tickAvailable: false }),
          ),
      ),
    );
    expect(await getMarketHealth()).toMatchObject({
      adapter: { status: 'unavailable' },
      lastTickAgeMs: -1,
    });
  });

  it('maps the real news feed to chart markers with currency and validity filtering', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              events: [
                {
                  title: 'US CPI',
                  country: 'USD',
                  date: '2026-11-20T13:30:00Z',
                  impact: 'High',
                  forecast: '0.2%',
                },
                {
                  title: 'EU CPI',
                  country: 'EUR',
                  date: '2026-11-20T13:30:00Z',
                  impact: 'Medium',
                },
                {
                  title: 'Holiday',
                  country: 'USD',
                  date: '2026-11-20T00:00:00Z',
                  impact: 'Holiday',
                },
                { title: 'Invalid', country: 'USD', date: 'invalid', impact: 'High' },
              ],
            }),
          ),
      ),
    );
    const events = await getEconomicEvents(['USD'], '2026-11-20', '2026-11-21');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: 'US CPI',
      time: '2026-11-20T13:30:00.000Z',
      currency: 'USD',
      impact: 'high',
      forecast: '0.2%',
    });
  });

  it('surfaces upstream failures without replacing them with an empty calendar', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ detail: 'Feed unavailable' }), { status: 503 }),
      ),
    );
    await expect(getEconomicEvents(['USD'], '2026-12-01', '2026-12-02')).rejects.toThrow(
      'Feed unavailable',
    );
  });
});
