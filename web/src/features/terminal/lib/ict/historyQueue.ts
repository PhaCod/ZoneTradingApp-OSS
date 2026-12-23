/** Limit expensive tick-backed second-candle requests across all chart panes. */
export function createHistoryQueue(limit: number) {
  let active = 0;
  const pending: (() => void)[] = [];

  return async function run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    if (active >= limit) {
      await new Promise<void>((resolve, reject) => {
        const ready = () => {
          signal?.removeEventListener('abort', abort);
          active++;
          resolve();
        };
        const abort = () => {
          const i = pending.indexOf(ready);
          if (i >= 0) {
            pending.splice(i, 1);
          }
          reject(new DOMException('Aborted', 'AbortError'));
        };
        pending.push(ready);
        signal?.addEventListener('abort', abort, { once: true });
      });
    } else {
      active++;
    }
    try {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      return await task();
    } finally {
      active--;
      pending.shift()?.();
    }
  };
}
export const runFineHistory = createHistoryQueue(2);
