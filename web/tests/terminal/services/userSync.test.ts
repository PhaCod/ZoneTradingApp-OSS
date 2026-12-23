import { beforeEach, expect, it, vi } from 'vitest';
import { storage } from '../../terminal-storage.ts';
import {
  hasCloudSession,
  markAccountSyncPending,
} from '../../../src/features/terminal/services/userSync.ts';
import {
  initializeTerminalStorage,
  terminalSnapshot,
  terminalStorage,
} from '../../../src/features/terminal/integration/storage.ts';
import { mergeTerminalIndicators } from '../../../src/features/terminal/integration/layout.ts';
import { createIndicator } from '../../../src/features/indicators/registry/index.ts';

beforeEach(() => storage.clear());
it('keeps authentication out of workspace exports', () => {
  storage.setItem('user', JSON.stringify({ id: 'owner' }));
  terminalStorage.setItem('chart-type', 'candles');
  const exported = terminalSnapshot();
  expect(exported.values).toEqual({ 'chart-type': 'candles' });
  expect(terminalStorage.getItem('access_token')).toBe('owner-token');
});
it('replaces workspace values without carrying the outgoing workspace into the next tab', () => {
  terminalStorage.setItem('chart-type', 'line');
  initializeTerminalStorage('next', { version: 1, values: { 'chart-type': 'area' } });
  expect(terminalSnapshot().values).toEqual({ 'chart-type': 'area' });
});
it('uses the workspace coordinator rather than bulk-importing original account data', () => {
  const flush = vi.fn();
  window.addEventListener('zonetrading:flush-terminal', flush);
  expect(hasCloudSession()).toBe(false);
  markAccountSyncPending();
  expect(flush).toHaveBeenCalledOnce();
  window.removeEventListener('zonetrading:flush-terminal', flush);
});
it('preserves individually hidden duplicate indicators when the legacy name remains active', () => {
  const first = createIndicator('builtin.ema');
  const second = { ...createIndicator('builtin.ema'), enabled: false };
  expect(
    mergeTerminalIndicators([first, second], ['EMA']).map((item) => item.enabled),
  ).toEqual([true, false]);
  expect(
    mergeTerminalIndicators([first, second], []).map((item) => item.enabled),
  ).toEqual([false, false]);
  expect(
    mergeTerminalIndicators([{ ...first, enabled: false }, second], ['EMA']).map(
      (item) => item.enabled,
    ),
  ).toEqual([true, false]);
});
