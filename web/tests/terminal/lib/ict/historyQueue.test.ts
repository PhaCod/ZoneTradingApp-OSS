import { describe, expect, it, vi } from 'vitest';
import { createHistoryQueue } from '../../../../src/features/terminal/lib/ict/historyQueue.ts';
describe('fine candle request queue', () => {
  it('caps work across panes and removes aborted queued requests', async () => {
    const run = createHistoryQueue(2);
    const release: (() => void)[] = [];
    const started = vi.fn();
    const task = () => {
      started();

      return new Promise<void>((resolve) => release.push(resolve));
    };
    const first = run(task);
    const second = run(task);
    const abort = new AbortController();
    const third = run(task, abort.signal);
    const fourth = run(task);
    const cancelled = expect(third).rejects.toMatchObject({ name: 'AbortError' });
    abort.abort();
    await cancelled;
    expect(started).toHaveBeenCalledTimes(2);
    release.shift()!();
    await first;
    await Promise.resolve();
    expect(started).toHaveBeenCalledTimes(3);
    release.shift()!();
    release.shift()!();
    await Promise.all([second, fourth]);
  });
});
