import { PINE_TIMEOUT_MS } from './limits.ts';
import type { PineRequest, PineResult } from './types.ts';

type WorkerPort = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>;
export type PineWorkerFactory = () => WorkerPort;
const createWorker: PineWorkerFactory = () =>
  new Worker(new URL('./pine.worker.ts', import.meta.url), {
    type: 'module',
    name: 'zonetrading-pine',
  });

export class PineClient {
  private worker: WorkerPort | null = null;
  private nextId = 0;
  private pending = new Map<
    number,
    { resolve: (result: PineResult) => void; timer: ReturnType<typeof setTimeout> }
  >();

  private readonly factory: PineWorkerFactory;

  constructor(factory: PineWorkerFactory = createWorker) {
    this.factory = factory;
  }

  request(payload: Omit<PineRequest, 'rid'>): Promise<PineResult> {
    if (!this.worker) {
      try {
        this.worker = this.factory();
        this.worker.onmessage = (event: MessageEvent<PineResult & { rid: number }>) => {
          const pending = this.pending.get(event.data.rid);
          if (!pending) {
            return;
          }
          clearTimeout(pending.timer);
          this.pending.delete(event.data.rid);
          pending.resolve(event.data);
        };
        this.worker.onerror = () => this.stop('Pine worker stopped unexpectedly.');
      } catch {
        return Promise.resolve({
          ok: false,
          errors: [{ message: 'Pine worker could not start.' }],
        });
      }
    }
    const rid = ++this.nextId;

    return new Promise((resolve) => {
      const timer = setTimeout(
        () => this.stop('Pine execution exceeded its time limit.'),
        PINE_TIMEOUT_MS,
      );
      this.pending.set(rid, { resolve, timer });
      try {
        this.worker!.postMessage({ ...payload, rid });
      } catch {
        this.stop('Pine request could not be sent.');
      }
    });
  }

  dispose(): void {
    this.stop('Pine request cancelled.');
  }

  private stop(message: string): void {
    this.worker?.terminate();
    this.worker = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, errors: [{ message }] });
    }
    this.pending.clear();
  }
}
