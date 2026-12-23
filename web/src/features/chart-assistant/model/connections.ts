import { useSyncExternalStore } from 'react';
import { sessionStore } from '../../auth/session.ts';
import type { Connections, Provider } from './types.ts';
import { strongestModel, type AssistantModel } from './models.ts';

type Catalog = {
  apiKey: string;
  models: AssistantModel[];
  truncated: boolean;
  nextCursor?: string;
};
type ModelStatus = 'verified' | 'unavailable';
const initial = () => ({
  provider: 'claude' as Provider,
  connections: empty(),
  catalogs: {} as Partial<Record<Provider, Catalog>>,
  modelStatuses: {} as Partial<Record<Provider, Record<string, ModelStatus>>>,
});

const empty = (): Connections => ({
  openai: { apiKey: '', model: '' },
  claude: { apiKey: '', model: '' },
  gemini: { apiKey: '', model: '' },
});
let state = initial();
const listeners = new Set<() => void>();
let owner = sessionStore.getSnapshot()?.user.id;
sessionStore.subscribe(() => {
  const next = sessionStore.getSnapshot()?.user.id;
  if (next !== owner) {
    owner = next;
    state = initial();
    listeners.forEach((listener) => listener());
  }
});

const actions = {
  recordModel: (
    provider: Provider,
    apiKey: string,
    model: string,
    status: ModelStatus,
  ) => {
    if (state.connections[provider].apiKey !== apiKey) {
      return;
    }
    state = {
      ...state,
      modelStatuses: {
        ...state.modelStatuses,
        [provider]: { ...state.modelStatuses[provider], [model]: status },
      },
      connections:
        status === 'unavailable' && state.connections[provider].model === model
          ? {
              ...state.connections,
              [provider]: { ...state.connections[provider], model: '' },
            }
          : state.connections,
    };
    listeners.forEach((listener) => listener());
  },
  clearModels: (provider: Provider) => {
    state = { ...state, catalogs: { ...state.catalogs, [provider]: undefined } };
    listeners.forEach((listener) => listener());
  },
  select: (provider: Provider) => {
    state = { ...state, provider };
    listeners.forEach((listener) => listener());
  },
  update: (provider: Provider, patch: Partial<Connections[Provider]>) => {
    const changedKey =
      patch.apiKey !== undefined && patch.apiKey !== state.connections[provider].apiKey;
    state = {
      ...state,
      connections: {
        ...state.connections,
        [provider]: {
          ...state.connections[provider],
          ...(changedKey ? { model: '' } : {}),
          ...patch,
        },
      },
      catalogs: changedKey
        ? { ...state.catalogs, [provider]: undefined }
        : state.catalogs,
      modelStatuses: changedKey
        ? { ...state.modelStatuses, [provider]: undefined }
        : state.modelStatuses,
    };
    listeners.forEach((listener) => listener());
  },
  saveModels: (provider: Provider, catalog: Catalog, append = false) => {
    if (state.connections[provider].apiKey !== catalog.apiKey) {
      return;
    }
    const existing = append ? (state.catalogs[provider]?.models ?? []) : [];
    const merged = [
      ...new Map(
        [...existing, ...catalog.models].map((model) => [model.id, model]),
      ).values(),
    ].slice(0, 500);
    const next = {
      ...catalog,
      models: merged,
      nextCursor: merged.length >= 500 ? undefined : catalog.nextCursor,
    };
    state = {
      ...state,
      catalogs: { ...state.catalogs, [provider]: next },
      connections: {
        ...state.connections,
        [provider]: {
          ...state.connections[provider],
          // Never replace an existing choice; only an empty choice defaults to
          // the strongest listed model (a listing is not proof of quota).
          model:
            state.connections[provider].model ||
            strongestModel(
              provider,
              merged.filter(
                (model) => state.modelStatuses[provider]?.[model.id] !== 'unavailable',
              ),
            )?.id ||
            '',
        },
      },
    };
    listeners.forEach((listener) => listener());
  },
};
export function useAssistantConnection() {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    () => state,
  );

  return {
    ...current,
    ...actions,
  };
}
