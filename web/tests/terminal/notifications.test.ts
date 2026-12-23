import { afterEach, describe, expect, it, vi } from 'vitest';
import { notifications } from '../../src/shared/lib/notifications.ts';

afterEach(() => {
  for (const item of notifications.getSnapshot()) {
    notifications.dismiss(item.id);
  }
});

describe('application notifications', () => {
  it('deduplicates each chart source, keeps actions, and clears only recovered sources', () => {
    const retry = vi.fn();
    notifications.error('Data', 'XAUUSD', {
      scope: 'chart-one',
      action: { label: 'Try again', onPress: retry },
    });
    const id = notifications.getSnapshot()[0]!.id;
    notifications.error('Data', 'XAUUSD updated', {
      scope: 'chart-one',
      action: { label: 'Try again', onPress: retry },
    });
    notifications.info('Info', 'Other source', { scope: 'chart-two' });
    expect(notifications.getSnapshot()).toHaveLength(2);
    expect(notifications.getSnapshot()[0]!.id).toBe(id);
    notifications.getSnapshot()[0]!.action!.onPress();
    expect(retry).toHaveBeenCalledOnce();
    notifications.dismissScope('chart-one');
    expect(notifications.getSnapshot().map((item) => item.scope)).toEqual(['chart-two']);
  });

  it('bounds the stack, preserves persistent notices and optional event expiry', () => {
    for (let index = 0; index < 5; index++) {
      notifications.info('Event', String(index), { durationMs: 8000 });
    }
    expect(notifications.getSnapshot().map((item) => item.message)).toEqual([
      '2',
      '3',
      '4',
    ]);
    notifications.error('Persistent', 'Retry later');
    expect(notifications.getSnapshot().at(-1)!.durationMs).toBeUndefined();
    const listener = vi.fn();
    const unsubscribe = notifications.subscribe(listener);
    notifications.success('Done', 'Saved');
    expect(listener).toHaveBeenCalledWith({
      type: 'success',
      title: 'Done',
      message: 'Saved',
    });
    unsubscribe();
  });
});
