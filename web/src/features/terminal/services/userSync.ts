export { getDrawingAccountId } from './drawingSession.ts';

/** Standalone legacy sync is disabled: the revisioned workspace owns these values. */
export function hasCloudSession(): boolean {
  return false;
}

export function markAccountSyncPending(): void {
  window.dispatchEvent(new Event('zonetrading:flush-terminal'));
}
