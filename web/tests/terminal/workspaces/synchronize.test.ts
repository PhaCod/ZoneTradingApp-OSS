import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../../src/shared/api/http.ts';
import { createWorkspace } from '../../../src/features/workspaces/model.ts';
import { workspaceStore } from '../../../src/features/workspaces/store.ts';
import { synchronizeWorkspaces } from '../../../src/features/workspaces/synchronize.ts';
import type { WorkspaceRecord } from '../../../src/features/workspaces/types.ts';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../../../src/features/workspaces/api.ts', () => ({ workspaceRequest: request }));
let server: WorkspaceRecord[];
let stop: (() => void) | undefined;
let store: ReturnType<typeof workspaceStore>;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  store = workspaceStore(crypto.randomUUID());
  server = [
    { ...createWorkspace('Shared'), revision: 1, dirty: false, provisional: false },
  ];
  request.mockReset().mockImplementation(async (path: string, options?: RequestInit) => {
    if (options?.method === 'PUT') {
      const current = server.find((record) => path.endsWith(record.id));
      const body = JSON.parse(String(options.body));
      if (!current || body.revision !== current.revision) {
        throw new ApiError(409, 'Stale');
      }
      Object.assign(current, { revision: current.revision + 1, document: body.document });

      return structuredClone(current);
    }

    return structuredClone(server);
  });
});
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.clearAllTimers();
  vi.useRealTimers();
});
const start = async () => {
  stop = synchronizeWorkspaces(store);
  await vi.advanceTimersByTimeAsync(1);
};
const edit = (name: string) =>
  store.set((current) => ({
    ...current,
    items: current.items.map((item) => ({
      ...item,
      dirty: true,
      document: { ...item.document, name },
    })),
  }));
const writes = () =>
  request.mock.calls.filter(([, options]) => options?.method === 'PUT');

it('refreshes another device automatically and does not echo or notify unchanged polls', async () => {
  await start();
  const notify = vi.fn();
  const unsubscribe = store.subscribe(notify);
  const initial = store.getSnapshot();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(store.getSnapshot()).toBe(initial);
  expect(notify).not.toHaveBeenCalled();
  server[0]!.revision++;
  server[0]!.document.layout.panes[0]!.timeframe = '5m';
  await vi.advanceTimersByTimeAsync(5_000);
  expect(store.getSnapshot().items[0]!.document.layout.panes[0]!.timeframe).toBe('5m');
  expect(store.getSnapshot().items[0]!.remoteVersion).toBe(2);
  expect(writes()).toHaveLength(0);
  unsubscribe();
});

it('keeps unsaved edits and blocks a conflicting remote revision', async () => {
  await start();
  edit('Local draft');
  server[0]!.revision++;
  server[0]!.document.name = 'Other device';
  window.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(store.getSyncSnapshot().state).toBe('conflict');
  expect(store.getSnapshot().items[0]!.document.name).toBe('Local draft');
  expect(writes()).toHaveLength(0);
});

it('refreshes on reconnect and does not hydrate the terminal for a rename alone', async () => {
  await start();
  const version = store.getSnapshot().items[0]!.remoteVersion;
  server[0]!.revision++;
  server[0]!.document.name = 'Renamed remotely';
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(1);
  expect(store.getSnapshot().items[0]!.document.name).toBe('Renamed remotely');
  expect(store.getSnapshot().items[0]!.remoteVersion).toBe(version);
});

it('never recreates a remotely deleted workspace over a local draft', async () => {
  await start();
  edit('Keep me');
  server = [];
  window.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(store.getSyncSnapshot().state).toBe('conflict');
  expect(store.getSnapshot().items[0]!.document.name).toBe('Keep me');
  expect(writes()).toHaveLength(0);
});

it('rebases an edit made while saving and serializes polling with writes', async () => {
  await start();
  const ordinary = request.getMockImplementation()!;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  request.mockImplementation(async (path: string, options?: RequestInit) => {
    if (options?.method === 'PUT' && first) {
      first = false;
      await gate;
    }

    return ordinary(path, options);
  });
  edit('First');
  await vi.advanceTimersByTimeAsync(1_000);
  edit('Second');
  await vi.advanceTimersByTimeAsync(5_000);
  expect(writes()).toHaveLength(1);
  release();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(writes()).toHaveLength(2);
  expect(server[0]!.document.name).toBe('Second');
  expect(store.getSyncSnapshot().state).toBe('saved');
});
