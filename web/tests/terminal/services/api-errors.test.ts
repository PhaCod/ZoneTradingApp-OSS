import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestJson } from '../../../src/shared/api/http.ts';
import { coreApi } from '../../../src/features/terminal/services/api/core.ts';
import { request } from '../../../src/features/terminal/services/api/request.ts';
import { apiErrorMessage } from '../../../src/shared/api/errorMessage.ts';

const detail = [
  {
    type: 'int_parsing',
    loc: ['query', 'from'],
    msg: 'Input should be a valid integer',
    input: '123.5',
  },
  {
    type: 'int_parsing',
    loc: ['query', 'to'],
    msg: 'Input should be a valid integer',
    input: '456.5',
  },
];
const message =
  'The request could not be validated. Check the supplied values and try again.';
afterEach(() => vi.unstubAllGlobals());

describe('API error messages', () => {
  it('reads a nested public message and omits arbitrary payloads and debug bodies', () => {
    expect(apiErrorMessage({ detail: { message: 'History unavailable' } })).toBe(
      'History unavailable',
    );
    for (const value of [
      { detail: [{ unexpected: true }] },
      { detail: '<html>Upstream gateway error</html>' },
      new Error('Traceback: private debug information'),
      { error: 'access_token=fixture-only-secret' },
      '[object Object],[object Object]',
    ]) {
      expect(apiErrorMessage(value, 'Request failed')).toBe('Request failed');
    }
  });
  for (const [name, read] of [
    ['shared', () => requestJson('/fixture')],
    ['terminal', () => request('/fixture')],
    ['tick navigation', () => coreApi.getAdjacentReplayTick('XAUUSD', 123, 1, 0, 500)],
    ['tick history', () => coreApi.getReplayTicks('XAUUSD', 0, 500)],
  ] as const) {
    it(`formats FastAPI validation arrays for ${name} without exposing input values`, async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(JSON.stringify({ detail }), { status: 422 })),
      );
      await expect(read()).rejects.toThrow(message);
    });
  }

  it('serializes fractional replay navigation timestamps as integer milliseconds', async () => {
    const fetch = vi.fn(
      async (_input: RequestInfo | URL) => new Response(JSON.stringify({ tick: null })),
    );
    vi.stubGlobal('fetch', fetch);
    await coreApi.getAdjacentReplayTick('XAUUSD', 123.75, 1, 1.25, 500.5);
    const url = new URL(String(fetch.mock.calls[0]![0]), 'http://fixture.test');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      at: '123',
      start: '2',
      end: '500',
    });
  });

  it.each([-1, 1] as const)(
    'preserves strict tick ordering from a fractional cursor in direction %s',
    async (direction) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const params = new URL(String(input), 'http://fixture.test').searchParams;
          const at = Number(params.get('at'));
          const start = Number(params.get('start'));
          const end = Number(params.get('end'));
          expect([at, start, end].every(Number.isSafeInteger)).toBe(true);
          expect(at).toBeGreaterThanOrEqual(start);
          expect(at).toBeLessThanOrEqual(end);
          const candidates = [122, 123, 124, 125].filter(
            (time) => time >= start && time <= end && (time - at) * direction > 0,
          );
          const timeMs = direction === 1 ? candidates[0] : candidates.at(-1);

          return new Response(
            JSON.stringify({ tick: timeMs == null ? null : { timeMs } }),
          );
        }),
      );
      const tick = await coreApi.getAdjacentReplayTick(
        'XAUUSD',
        123.75,
        direction,
        1.25,
        500.5,
      );
      expect(tick?.timeMs).toBe(direction === 1 ? 124 : 123);
    },
  );
});
