import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useAssistantConnection } from '../../../src/features/chart-assistant/model/connections.ts';
import { discoverModels } from '../../../src/features/chart-assistant/model/model-discovery.ts';
import { listModels } from '../../../src/features/chart-assistant/model/api.ts';
import { ApiError, requestJson } from '../../../src/shared/api/http.ts';
import { assistantError } from '../../../src/features/chart-assistant/model/errors.ts';
import type { ModelList } from '../../../src/features/chart-assistant/model/models.ts';

vi.mock('../../../src/features/chart-assistant/model/api.ts', () => ({
  listModels: vi.fn(),
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('shared model discovery', () => {
  it('shares one GET relay between two panels and one panel can cancel without affecting the other', async () => {
    let finish!: (result: ModelList) => void;
    vi.mocked(listModels).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const first = new AbortController();
    const second = new AbortController();
    const one = discoverModels('openai', 'private-key', first.signal);
    const two = discoverModels('openai', 'private-key', second.signal);
    expect(listModels).toHaveBeenCalledTimes(1);
    const cancelled = expect(one).rejects.toMatchObject({ name: 'AbortError' });
    first.abort();
    expect(vi.mocked(listModels).mock.calls[0]![2].aborted).toBe(false);
    finish({ models: ['gpt-text'] });
    await cancelled;
    await expect(two).resolves.toEqual({ models: ['gpt-text'] });
  });

  it('aborts the upstream request when its last consumer leaves and keeps provider/key/page identities separate', async () => {
    vi.mocked(listModels).mockReset();
    vi.mocked(listModels).mockImplementation(() => new Promise(() => {}));
    const controllers = Array.from({ length: 4 }, () => new AbortController());
    const requests = [
      discoverModels('openai', 'first-key', controllers[0]!.signal),
      discoverModels('openai', 'second-key', controllers[1]!.signal),
      discoverModels('claude', 'first-key', controllers[2]!.signal),
      discoverModels('claude', 'first-key', controllers[3]!.signal, 'next-page'),
    ];
    const failures = requests.map((request) =>
      expect(request).rejects.toMatchObject({ name: 'AbortError' }),
    );
    expect(listModels).toHaveBeenCalledTimes(4);
    controllers.forEach((controller) => controller.abort());
    expect(vi.mocked(listModels).mock.calls.every((call) => call[2].aborted)).toBe(true);
    await Promise.all(failures);
  });
});

it('preserves structured quota/rate codes while retaining older plain-string API errors', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        json: async () => ({
          detail: { code: 'provider_quota_exceeded', message: 'Quota exhausted' },
        }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        json: async () => ({
          detail: {
            code: 'provider_rate_limit',
            message: 'Slow down',
            retryAfterSeconds: 12,
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ detail: 'Older API error' }),
      }),
  );
  const quota = await requestJson('/assistant/chat').catch((error: unknown) => error);
  expect(quota).toBeInstanceOf(ApiError);
  expect(quota).toMatchObject({ status: 429, code: 'provider_quota_exceeded' });
  const t = (key: string) => key;
  expect(assistantError(quota, t)).toBe('assistantQuotaExceeded');
  const rate = await requestJson('/assistant/chat').catch((error: unknown) => error);
  expect(assistantError(rate, t)).toBe('assistantRateLimited assistantRetryAfter 12s.');
  await expect(requestJson('/assistant/chat')).rejects.toMatchObject({
    message: 'Older API error',
    status: 400,
  });
});

it('tracks only successful replies, skips confirmed unavailable models and clears model status on key changes', () => {
  const { result, unmount } = renderHook(() => useAssistantConnection());
  act(() => result.current.update('openai', { apiKey: 'status-test-key' }));
  act(() =>
    result.current.saveModels('openai', {
      apiKey: 'status-test-key',
      truncated: false,
      models: [
        { id: 'blocked', name: 'Blocked model' },
        { id: 'working', name: 'Working model' },
      ],
    }),
  );
  expect(result.current.connections.openai.model).toBe('blocked');
  act(() =>
    result.current.recordModel('openai', 'status-test-key', 'blocked', 'unavailable'),
  );
  expect(result.current.connections.openai.model).toBe('');
  act(() =>
    result.current.saveModels('openai', {
      apiKey: 'status-test-key',
      truncated: false,
      models: [
        { id: 'blocked', name: 'Blocked model' },
        { id: 'working', name: 'Working model' },
      ],
    }),
  );
  expect(result.current.connections.openai.model).toBe('working');
  act(() =>
    result.current.recordModel('openai', 'status-test-key', 'working', 'verified'),
  );
  expect(result.current.modelStatuses.openai).toEqual({
    blocked: 'unavailable',
    working: 'verified',
  });
  act(() => result.current.update('openai', { apiKey: 'other-key' }));
  expect(result.current.modelStatuses.openai).toBeUndefined();
  act(() =>
    result.current.recordModel('openai', 'status-test-key', 'working', 'verified'),
  );
  expect(result.current.modelStatuses.openai).toBeUndefined();
  act(() => result.current.update('openai', { apiKey: '' }));
  unmount();
});
