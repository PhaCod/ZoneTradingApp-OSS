import { useEffect, useState } from 'react';

/**
 * The launcher channel of the ZoneTrading desktop app (pywebview). It exists only
 * inside the app window on the host machine: Share links and ordinary browsers
 * never see `pywebview.api.desktop`, so nothing here is reachable over the web.
 */
export type HostMessage = { key: string; values?: Record<string, unknown> };

type HostReply =
  | { ok: true; result: unknown }
  | { ok: false; error: string; values?: Record<string, unknown> };

export type PickKind = 'open' | 'save' | 'folder';

export type WindowLayout = {
  managed: boolean;
  count: number;
  panel: { x: number; y: number; w: number; h: number } | null;
};

type HostBridge = {
  desktop: (method: string, params?: Record<string, unknown>) => Promise<HostReply>;
  pick_path: (
    kind: PickKind,
    options?: { directory?: string; name?: string; types?: string[] },
  ) => Promise<string | null>;
  window_layout: (enabled: boolean) => Promise<WindowLayout>;
};

type BridgeWindow = Window & { pywebview?: { api?: Partial<HostBridge> } };

export class HostError extends Error {
  readonly key: string;
  readonly values: Record<string, unknown>;

  constructor(key: string, values: Record<string, unknown> = {}) {
    super(key);
    this.key = key;
    this.values = values;
  }
}

export function readHostBridge(): HostBridge | null {
  const api = (window as BridgeWindow).pywebview?.api;

  return api &&
    typeof api.desktop === 'function' &&
    typeof api.pick_path === 'function' &&
    typeof api.window_layout === 'function'
    ? (api as HostBridge)
    : null;
}

/** The host bridge once pywebview has injected it, else null. */
export function useHostBridge(): HostBridge | null {
  const [bridge, setBridge] = useState<HostBridge | null>(readHostBridge);
  useEffect(() => {
    if (bridge) {
      return;
    }
    const ready = () => setBridge(readHostBridge());
    window.addEventListener('pywebviewready', ready);

    return () => window.removeEventListener('pywebviewready', ready);
  }, [bridge]);

  return bridge;
}

export async function hostCall<T>(
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const bridge = readHostBridge();
  if (!bridge) {
    throw new HostError('host.error.unavailable');
  }
  const reply = await bridge.desktop(method, params);
  if (!reply || typeof reply !== 'object') {
    throw new HostError('host.error.unavailable');
  }
  if (!reply.ok) {
    throw new HostError(reply.error, reply.values ?? {});
  }

  return reply.result as T;
}

export type JobState = {
  id: string;
  state: 'running' | 'done' | 'error';
  progress: number | null;
  status: HostMessage | null;
  result: unknown;
  error: HostMessage | null;
};

const JOB_POLL_MS = 400;

/** Starts a launcher job and resolves with its result; progress is reported. */
export async function runJob<T>(
  method: string,
  params: Record<string, unknown> = {},
  onProgress?: (job: JobState) => void,
  signal?: AbortSignal,
): Promise<T> {
  const { job: id } = await hostCall<{ job: string }>(method, params);
  for (;;) {
    if (signal?.aborted) {
      await hostCall('job_cancel', { id }).catch(() => undefined);
      throw new HostError('host.cancelled');
    }
    const job = await hostCall<JobState>('job', { id });
    onProgress?.(job);
    if (job.state === 'done') {
      return job.result as T;
    }
    if (job.state === 'error') {
      const failure = job.error ?? { key: 'host.error.failed' };
      throw new HostError(failure.key, failure.values ?? {});
    }
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_MS));
  }
}

export function pickPath(
  kind: PickKind,
  options: { directory?: string; name?: string; types?: string[] } = {},
): Promise<string | null> {
  const bridge = readHostBridge();

  return bridge ? bridge.pick_path(kind, options) : Promise.resolve(null);
}

export function readWindowLayout(enabled: boolean): Promise<WindowLayout | null> {
  const bridge = readHostBridge();

  return bridge ? bridge.window_layout(enabled).catch(() => null) : Promise.resolve(null);
}

export function errorMessage(error: unknown): HostMessage {
  return error instanceof HostError
    ? { key: error.key, values: error.values }
    : { key: 'host.error.failed', values: { error: String(error) } };
}
