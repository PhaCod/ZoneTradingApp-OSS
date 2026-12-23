import { describe, expect, it, vi } from 'vitest';
import { ReplayTickQueue } from '../../../src/features/terminal/services/replayTickQueue.ts';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

describe('tick request priority', () => {
  it('runs a user request ahead of queued history without parallel downloads', async () => {
    const queue = new ReplayTickQueue();
    const first = deferred();
    const order: string[] = [];
    const signal = new AbortController().signal;
    const active = queue.run('active', 'background', signal, () => {
      order.push('active');

      return first.promise;
    });
    const background = queue.run('history', 'background', signal, async () => {
      order.push('history');
    });
    const foreground = queue.run('next', 'foreground', signal, async () => {
      order.push('next');
    });
    expect(order).toEqual(['active']);
    first.resolve();
    await Promise.all([active, background, foreground]);
    expect(order).toEqual(['active', 'next', 'history']);
  });

  it('promotes an already queued prefetch when Next needs that same window', async () => {
    const queue = new ReplayTickQueue();
    const first = deferred();
    const signal = new AbortController().signal;
    const active = queue.run('active', 'background', signal, () => first.promise);
    const order: string[] = [];
    const earlier = queue.run('earlier', 'background', signal, async () => {
      order.push('earlier');
    });
    const needed = queue.run('needed', 'background', signal, async (priority) => {
      order.push(priority);
    });
    queue.promote('needed');
    first.resolve();
    await Promise.all([active, earlier, needed]);
    expect(order).toEqual(['foreground', 'earlier']);
  });

  it('drops cancelled queued work before it reaches the API', async () => {
    const queue = new ReplayTickQueue();
    const first = deferred();
    const active = queue.run(
      'active',
      'background',
      new AbortController().signal,
      () => first.promise,
    );
    const controller = new AbortController();
    const fetch = vi.fn(async () => undefined);
    const cancelled = queue.run('old seek', 'background', controller.signal, fetch);
    const rejection = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    first.resolve();
    await Promise.all([active, rejection]);
    expect(fetch).not.toHaveBeenCalled();
  });
});
