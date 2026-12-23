import { ApiError, requestJson } from '../../shared/api/http.ts';
import { sessionStore, type Session } from './session.ts';
import { setHostSignIn } from '../desktop-shell/host/hostSignIn.ts';

let refreshing: Promise<Session> | null = null;

/** Public Core auth policy (`GET /api/auth/config`). Older Core has no route. */
export interface AuthConfig {
  registration?: string;
  registrationEnabled: boolean;
  guestAccess?: boolean;
  passwordMinLength?: number;
}

let authConfig: Promise<AuthConfig | null> | null = null;

/** Loaded once per page; a missing route or failure keeps registration visible. */
export function loadAuthConfig(): Promise<AuthConfig | null> {
  authConfig ??= requestJson<AuthConfig>('/auth/config').catch(() => {
    authConfig = null;

    return null;
  });

  return authConfig;
}

export function resetAuthConfigForTests() {
  authConfig = null;
}

export async function authenticate(
  email: string,
  password: string,
  register = false,
): Promise<void> {
  const session = await requestJson<Session>(
    register ? '/auth/register' : '/auth/login',
    {
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify({ email, password }),
    },
  );
  setHostSignIn(true);
  sessionStore.set(session);
}

export async function signOut(): Promise<void> {
  const session = sessionStore.getSnapshot();
  // In the host's app window, stay signed out until the next manual sign-in.
  setHostSignIn(false);
  sessionStore.set(null);
  if (session) {
    await requestJson('/auth/logout', {
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify({ refreshToken: session.refreshToken }),
    }).catch(() => {});
  }
}

export async function accountRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const session = sessionStore.getSnapshot();
  if (!session) {
    throw new ApiError(401, 'Sign in to sync workspaces.');
  }
  const request = (token: string) =>
    requestJson<T>(path, {
      ...options,
      credentials: 'include',
      headers: { ...options.headers, Authorization: `Bearer ${token}` },
    });
  try {
    return await request(session.accessToken);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) {
      throw error;
    }
    const renewed = await refreshSession(session);

    return request(renewed.accessToken);
  }
}

/** One shared refresh for every caller; Core rotates refresh tokens. */
export async function refreshSession(
  session = sessionStore.getSnapshot(),
): Promise<Session> {
  if (!session) {
    throw new ApiError(401, 'Sign in to sync workspaces.');
  }
  refreshing ??= requestJson<Session>('/auth/refresh', {
    method: 'POST',
    credentials: 'include',
    body: JSON.stringify({ refreshToken: session.refreshToken }),
  })
    .catch((error: unknown) => {
      if (
        error instanceof ApiError &&
        (error.status === 401 || error.status === 403) &&
        sessionStore.getSnapshot()?.user.id === session.user.id
      ) {
        sessionStore.set(null);
      }
      throw error;
    })
    .finally(() => {
      refreshing = null;
    });
  const renewed = await refreshing;
  if (sessionStore.getSnapshot()?.user.id !== session.user.id) {
    throw new ApiError(401, 'Session changed.');
  }
  sessionStore.set(renewed);

  return renewed;
}

export async function fetchWsTicket(): Promise<string | null> {
  const session = sessionStore.getSnapshot();
  if (!session) {
    return null;
  }
  try {
    const res = await accountRequest<{ ticket: string; expiresInSeconds: number }>(
      '/auth/ws-ticket',
      { method: 'POST' },
    );

    return res.ticket || null;
  } catch {
    return null;
  }
}

/** True only when a readable JWT expiry falls within `marginMs`; opaque tokens are left alone. */
export function accessTokenExpiring(token: string, marginMs = 30_000): boolean {
  try {
    const payload = JSON.parse(
      atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')),
    ) as { exp?: unknown };

    return typeof payload.exp === 'number' && payload.exp * 1000 - Date.now() < marginMs;
  } catch {
    return false;
  }
}
