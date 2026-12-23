import { PineClient } from './client.ts';
import { loadPineDataset, type PineDataLoader } from './datasets.ts';
import { PINE_DATASET_LIMIT } from './limits.ts';
import type { PineBars, PineDataset, PineRequest, PineResult } from './types.ts';

export interface PineRun extends Omit<PineRequest, 'rid' | 'type'> {
  bars: PineBars;
  replay: boolean;
}

/** Coalesce ticks while a script is busy; never queue an unbounded list of runs. */
export class PineRunner {
  private client = new PineClient();
  private abort = new AbortController();
  private latest: PineRun | null = null;
  private revision = 0;
  private running = false;
  private disposed = false;
  private datasets: Record<string, PineDataset | null> = {};
  private datasetScope = '';
  private datasetUpdatedAt = 0;
  private lastScope = '';
  private lastFinished = 0;
  private lastDuration = 0;

  private readonly load: PineDataLoader;
  private readonly publish: (result: PineResult, run: PineRun) => void;

  constructor(load: PineDataLoader, publish: (result: PineResult, run: PineRun) => void) {
    this.load = load;
    this.publish = publish;
  }

  submit(run: PineRun): void {
    this.latest = run;
    this.revision++;
    if (!this.running && !this.disposed) {
      void this.pump();
    }
  }

  private async pump(): Promise<void> {
    this.running = true;
    while (this.latest && !this.disposed) {
      const run = this.latest;
      const revision = this.revision;
      this.latest = null;
      const scope = JSON.stringify([
        run.source,
        run.meta,
        run.replay,
        run.bars.t[0],
        run.bars.t.at(-1),
      ]);
      // A tick of the same chart re-runs the whole script: keep the Worker at most
      // about half busy so heavy scripts do not run back to back on every tick.
      if (scope === this.lastScope) {
        const wait =
          this.lastFinished + Math.min(this.lastDuration, 5000) - performance.now();
        if (wait > 0) {
          await new Promise((resolve) => setTimeout(resolve, wait));
          if (this.disposed) {
            break;
          }
          if (this.latest) {
            continue;
          }
        }
      }
      const started = performance.now();
      if (
        scope !== this.datasetScope ||
        (!run.replay && Date.now() - this.datasetUpdatedAt > 5000)
      ) {
        this.datasets = {};
        this.datasetScope = scope;
        this.datasetUpdatedAt = Date.now();
      }
      let result: PineResult = { ok: false };
      for (let round = 0; round < 4 && !this.disposed; round++) {
        result = await this.client.request({
          ...run,
          type: 'run',
          datasets: this.datasets,
        });
        const fresh = (result.needs ?? []).filter((need) => !(need.key in this.datasets));
        if (!result.ok || !fresh.length) {
          break;
        }
        if (Object.keys(this.datasets).length + fresh.length > PINE_DATASET_LIMIT) {
          result = {
            ok: false,
            errors: [{ message: 'Pine requested too many external datasets.' }],
          };
          break;
        }
        await Promise.all(
          fresh.map(async (need) => {
            try {
              this.datasets[need.key] = await loadPineDataset(
                need,
                run.bars,
                this.load,
                this.abort.signal,
                run.replay,
              );
            } catch {
              this.datasets[need.key] = null;
            }
          }),
        );
      }
      if (!this.disposed && revision === this.revision) {
        this.publish(result, run);
      }
      this.lastScope = scope;
      this.lastFinished = performance.now();
      this.lastDuration = this.lastFinished - started;
    }
    this.running = false;
  }

  dispose(): void {
    this.disposed = true;
    this.latest = null;
    this.abort.abort();
    this.client.dispose();
  }
}
