import { readStorage, writeStorage } from '../../../shared/lib/storage.ts';
import { sessionStore, type Session } from '../../auth/session.ts';
import { hostCall, readHostBridge } from './hostClient.ts';

/**
 * Inside the app window on the host machine the owner is signed in without a
 * password (the launcher mints a session for its host account). Share links and
 * other browsers still sign in normally. Signing out in the app window turns this
 * off until the next manual sign-in, so another account can be used.
 */
const OPT_OUT_KEY = 'zonetrading.hostSignIn';

export const hostSignInEnabled = (): boolean => readStorage(OPT_OUT_KEY) !== 'off';

export function setHostSignIn(enabled: boolean) {
  if (!readHostBridge()) {
    return;
  }
  writeStorage(OPT_OUT_KEY, enabled ? null : 'off');
}

/** Signs the host account in; resolves false when there is none. */
export async function signInHostAccount(force = false): Promise<boolean> {
  if (!force && (sessionStore.getSnapshot() || !hostSignInEnabled())) {
    return false;
  }
  const session = await hostCall<Session | null>('host_session');
  if (!session) {
    return false;
  }
  setHostSignIn(true);
  sessionStore.set(session);

  return true;
}
