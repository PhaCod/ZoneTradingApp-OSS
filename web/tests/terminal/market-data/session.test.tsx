import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { sessionStore } from '../../../src/features/auth/session.ts';
import { useMarketCandles } from '../../../src/features/market-data/useMarketCandles.ts';

vi.mock('../../../src/features/market-data/api.ts', () => ({
  getCandles: vi.fn(async () => [
    { time: 1800000000, open: 100, high: 102, low: 99, close: 101, volume: 1 },
  ]),
}));

class FakeSocket {
  static instances: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  close = vi.fn();
  send = vi.fn();
  readonly url: string;

  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }
}

beforeEach(() => {
  sessionStore.set(null);
  FakeSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeSocket);
});

afterEach(() => {
  sessionStore.set(null);
  vi.unstubAllGlobals();
});

it('replaces the mounted chart socket on sign-in, token renewal and sign-out', async () => {
  const { result, unmount } = renderHook(() => useMarketCandles('XAUUSD', '15m'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  const guest = FakeSocket.instances.at(-1)!;
  expect(new URL(guest.url).search).toBe('');
  const signIn = (accessToken: string) => {
    act(() => {
      sessionStore.set({
        accessToken,
        refreshToken: 'test-refresh',
        user: { id: 'test-owner', email: 'owner@example.test' },
      });
    });
  };
  signIn('test-first-token');
  const signedIn = FakeSocket.instances.at(-1)!;
  expect(guest.close).toHaveBeenCalledOnce();
  expect(new URL(signedIn.url).searchParams.get('access_token')).toBe('test-first-token');
  signIn('test-renewed-token');
  const renewed = FakeSocket.instances.at(-1)!;
  expect(signedIn.close).toHaveBeenCalledOnce();
  expect(new URL(renewed.url).searchParams.get('access_token')).toBe(
    'test-renewed-token',
  );
  act(() => sessionStore.set(null));
  expect(renewed.close).toHaveBeenCalledOnce();
  expect(new URL(FakeSocket.instances.at(-1)!.url).search).toBe('');
  unmount();
  expect(FakeSocket.instances.at(-1)!.close).toHaveBeenCalledOnce();
});
