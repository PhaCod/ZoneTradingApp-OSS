export type TickLoadPriority = 'foreground' | 'background';

type Job = { key: string; priority: TickLoadPriority; run: () => Promise<void> };

/** Keep only one tick request in flight; user actions precede queued backfill. */
export class ReplayTickQueue {
  private pending: Job[] = [];
  private running = false;

  promote(key: string) {
    for (const job of this.pending) {
      if (job.key === key) {
        job.priority = 'foreground';
      }
    }
  }

  run<T>(
    key: string,
    priority: TickLoadPriority,
    signal: AbortSignal,
    task: (priority: TickLoadPriority) => Promise<T>,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));

        return;
      }
      const job: Job = {
        key,
        priority,
        run: async () => {
          signal.removeEventListener('abort', cancel);
          try {
            resolve(await task(job.priority));
          } catch (error) {
            reject(error);
          } finally {
            this.running = false;
            this.drain();
          }
        },
      };
      const cancel = () => {
        this.pending = this.pending.filter((item) => item !== job);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      signal.addEventListener('abort', cancel, { once: true });
      this.pending.push(job);
      this.drain();
    });
  }

  private drain() {
    if (this.running || !this.pending.length) {
      return;
    }
    const urgent = this.pending.findIndex((job) => job.priority === 'foreground');
    const job = this.pending.splice(urgent < 0 ? 0 : urgent, 1)[0]!;
    this.running = true;
    void job.run();
  }
}
