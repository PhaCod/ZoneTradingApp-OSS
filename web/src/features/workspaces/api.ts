import { requestJson } from '../../shared/api/http.ts';
import { accountRequest } from '../auth/api.ts';
import { sessionStore } from '../auth/session.ts';

let prepared: { actor: string; pending: Promise<unknown> } | null = null;

/** Establish the HttpOnly guest cookie before parallel workspace/template requests. */
export async function workspaceRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const session = sessionStore.getSnapshot();
  const actor = session?.user.id ?? 'guest';
  if (prepared?.actor !== actor) {
    const pending = session
      ? accountRequest('/workspaces/session')
      : requestJson('/workspaces/session');
    prepared = { actor, pending };
    void pending.catch(() => {
      if (prepared?.pending === pending) {
        prepared = null;
      }
    });
  }
  await prepared.pending;
  if ((sessionStore.getSnapshot()?.user.id ?? 'guest') !== actor) {
    throw new DOMException('Workspace owner changed', 'AbortError');
  }

  return session ? accountRequest<T>(path, options) : requestJson<T>(path, options);
}
