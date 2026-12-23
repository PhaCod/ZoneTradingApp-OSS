import { requestJson } from '../../../shared/api/http.ts';
import { accountRequest } from '../../auth/api.ts';
import { sessionStore } from '../../auth/session.ts';

export function tradingHeaders(): Record<string, string> {
  const session = sessionStore.getSnapshot();

  return session ? { Authorization: `Bearer ${session.accessToken}` } : {};
}

export async function tradingRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const normalized = path.startsWith('/api/') ? path.slice(4) : `/trading${path}`;

  return sessionStore.getSnapshot()
    ? accountRequest<T>(normalized, options)
    : requestJson<T>(normalized, options);
}
