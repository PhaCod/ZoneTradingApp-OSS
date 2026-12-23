import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { refreshSession, restoreSession, signOut } from './api.ts';
import { sessionStore, type Session } from './session.ts';

const SAMPLE_SESSION: Session = {
  accessToken: 'acc-123',
  refreshToken: 'ref-123',
  user: { id: 'u-1', email: 'trader@zonetrading.dev' },
};

describe('auth session cookie bootstrap & hygiene', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    window.localStorage.clear();
    sessionStore.set(null);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    window.localStorage.clear();
    sessionStore.set(null);
    vi.restoreAllMocks();
  });

  it('restores in-memory session from HttpOnly cookie via POST /auth/refresh with zero localStorage writes', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(SAMPLE_SESSION), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const [first, second] = await Promise.all([restoreSession(), restoreSession()]);

    // Single-flight: only 1 network call even with concurrent callers
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toMatch(/\/auth\/refresh$/);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    expect(init.body).toBe('{}');

    expect(first).toEqual(SAMPLE_SESSION);
    expect(second).toEqual(SAMPLE_SESSION);
    expect(sessionStore.getSnapshot()).toEqual(SAMPLE_SESSION);
    expect(window.localStorage.length).toBe(0);
  });

  it('keeps session null without throwing when /auth/refresh returns 401', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    ) as typeof fetch;

    const res = await restoreSession();
    expect(res).toBeNull();
    expect(sessionStore.getSnapshot()).toBeNull();
  });

  it('skips restoreSession when desktop host opt-out flag is set to off', async () => {
    window.localStorage.setItem('zonetrading.hostSignIn', 'off');
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as typeof fetch;

    const res = await restoreSession();
    expect(res).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('allows refreshSession(null) to fall back to HttpOnly cookie and throws 401 when rejected', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(SAMPLE_SESSION), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Invalid refresh token' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    globalThis.fetch = fetchMock as typeof fetch;

    const renewed = await refreshSession(null);
    expect(renewed).toEqual(SAMPLE_SESSION);
    expect(sessionStore.getSnapshot()).toEqual(SAMPLE_SESSION);

    sessionStore.set(null);
    await expect(refreshSession(null)).rejects.toMatchObject({ status: 401 });
  });

  it('calls POST /auth/logout with credentials: include even when sessionStore is already null', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    await signOut();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toMatch(/\/auth\/logout$/);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    expect(init.body).toBe('{}');
  });
});
