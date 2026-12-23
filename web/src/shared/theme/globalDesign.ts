import { useSyncExternalStore } from 'react';
import { requestJson } from '../api/http.ts';

export interface GlobalDesign {
  radius: number;
  fontSize: number;
}
export interface GlobalDesignRecord {
  revision: number;
  document: GlobalDesign;
}

export const DEFAULT_GLOBAL_DESIGN: GlobalDesign = { radius: 6, fontSize: 14 };
let current: GlobalDesignRecord = { revision: 0, document: DEFAULT_GLOBAL_DESIGN };
let pending: Promise<GlobalDesignRecord> | null = null;
let loaded = false;
const listeners = new Set<() => void>();

export function acceptGlobalDesign(record: GlobalDesignRecord) {
  if (
    !Number.isInteger(record.revision) ||
    !Number.isInteger(record.document.radius) ||
    !Number.isInteger(record.document.fontSize) ||
    record.document.radius < 0 ||
    record.document.radius > 24 ||
    record.document.fontSize < 12 ||
    record.document.fontSize > 18
  ) {
    throw new Error('The global design configuration is invalid.');
  }
  if (record.revision < current.revision) {
    return;
  }
  loaded = true;
  if (JSON.stringify(record) !== JSON.stringify(current)) {
    current = record;
    for (const listener of listeners) {
      listener();
    }
  }
}

export function loadGlobalDesign(refresh = false): Promise<GlobalDesignRecord> {
  if (pending) {
    return pending;
  }
  if (loaded && !refresh) {
    return Promise.resolve(current);
  }
  pending = requestJson<GlobalDesignRecord>('/application/design')
    .then((record) => {
      acceptGlobalDesign(record);

      return current;
    })
    .finally(() => {
      pending = null;
    });

  return pending;
}

export function useGlobalDesign() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    () => current,
  );
}

/** Storage carries an invalidation signal only; design values always come from Core. */
export function notifyGlobalDesignChanged(record: GlobalDesignRecord) {
  acceptGlobalDesign(record);
  try {
    localStorage.setItem('zonetrading.global-design.updated', crypto.randomUUID());
  } catch {
    /* Storage can be blocked. */
  }
}
