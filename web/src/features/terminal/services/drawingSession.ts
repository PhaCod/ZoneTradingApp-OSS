import { terminalStorage } from '../integration/storage.ts';
/** Drawing cache ownership survives temporary loss of the access token. */
export function getDrawingAccountId(): string | null {
  try {
    const user: unknown = JSON.parse(terminalStorage.getItem('user') ?? 'null');
    const id = user && typeof user === 'object' && 'id' in user ? user.id : null;

    return typeof id === 'string' &&
      id !== 'demo-user' &&
      terminalStorage.getItem('is_demo') !== 'true'
      ? id
      : null;
  } catch {
    return null;
  }
}

export function hasDrawingCloudSession(): boolean {
  // Account drawings use their own revisioned endpoint; legacy records stay intact.
  return getDrawingAccountId() != null;
}
