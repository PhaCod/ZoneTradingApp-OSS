import { sessionStore } from '../../auth/session.ts';
import { listModels } from './api.ts';
import type { ModelList } from './models.ts';
import type { Provider } from './types.ts';

type Discovery = {
  controller: AbortController;
  promise: Promise<ModelList>;
  subscribers: number;
};
const pending = new Map<string, Discovery>();
let owner = sessionStore.getSnapshot()?.user.id;
sessionStore.subscribe(() => {
  const next = sessionStore.getSnapshot()?.user.id;
  if (next !== owner) {
    owner = next;
    pending.forEach((job) => job.controller.abort());
    pending.clear();
  }
});

/** Chart AI and Pine AI share one list request; no inference/probing is performed. */
export function discoverModels(
  provider: Provider,
  apiKey: string,
  signal: AbortSignal,
  cursor?: string,
) {
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  const identity = JSON.stringify([provider, apiKey, cursor ?? '']);
  let job = pending.get(identity);
  if (!job) {
    const controller = new AbortController();
    job = {
      controller,
      promise: listModels(provider, apiKey, controller.signal, cursor),
      subscribers: 0,
    };
    pending.set(identity, job);
    const current = job;
    const finished = () => {
      if (pending.get(identity) === current) {
        pending.delete(identity);
      }
    };
    void job.promise.then(finished, finished);
  }
  const current = job;
  current.subscribers++;

  return new Promise<ModelList>((resolve, reject) => {
    let released = false;
    const release = () => {
      if (released) {
        return;
      }
      released = true;
      signal.removeEventListener('abort', abort);
      current.subscribers--;
      if (!current.subscribers) {
        current.controller.abort();
        if (pending.get(identity) === current) {
          pending.delete(identity);
        }
      }
    };
    const abort = () => {
      release();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
    void current.promise.then(
      (result) => {
        if (!signal.aborted) {
          resolve(result);
        }
        release();
      },
      (error: unknown) => {
        reject(error);
        release();
      },
    );
  });
}
