import { afterEach, expect, it, vi } from 'vitest';
import { assistantRequest } from '../../../src/features/chart-assistant/model/request.ts';
import { assistantError } from '../../../src/features/chart-assistant/model/errors.ts';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('turns a non-JSON Cloudflare 524 into a localized timeout without retrying', async () => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: false,
    status: 524,
    json: async () => {
      throw new SyntaxError('HTML response');
    },
  });
  vi.stubGlobal('fetch', fetchMock);
  const error = await assistantRequest(
    '/assistant/chat',
    { method: 'POST' },
    new AbortController().signal,
    1000,
  ).catch((cause: unknown) => cause);
  expect(error).toMatchObject({ status: 504, code: 'assistant_timeout' });
  expect(assistantError(error, (key) => key)).toBe('assistantTimedOut');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('aborts an unresponsive gateway at its deadline and releases the timer', async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn(
    (_url: string, options: RequestInit) =>
      new Promise((_resolve, reject) => {
        options.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
  const request = assistantRequest(
    '/assistant/chat',
    {},
    new AbortController().signal,
    20,
  );
  const result = expect(request).rejects.toMatchObject({
    code: 'assistant_timeout',
    status: 504,
  });
  await vi.advanceTimersByTimeAsync(20);
  await result;
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('preserves user cancellation and never labels it a provider timeout', async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_url: string, options: RequestInit) =>
        new Promise((_resolve, reject) => {
          options.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        }),
    ),
  );
  const controller = new AbortController();
  const request = assistantRequest('/assistant/chat', {}, controller.signal, 1000);
  const result = expect(request).rejects.toMatchObject({ name: 'AbortError' });
  controller.abort();
  await result;
  expect(vi.getTimerCount()).toBe(0);
});

it('model-list timeouts use loading guidance rather than chart-analysis guidance', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: false,
      status: 504,
      json: async () => ({
        detail: { code: 'provider_models_timeout', message: 'Models timed out' },
      }),
    }),
  );
  const error = await assistantRequest(
    '/assistant/models',
    {},
    new AbortController().signal,
    1000,
  ).catch((cause: unknown) => cause);
  expect(error).toMatchObject({ code: 'assistant_models_timeout' });
  expect(assistantError(error, (key) => key)).toBe('assistantModelsTimedOut');
});
