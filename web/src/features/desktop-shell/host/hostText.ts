import { useCallback, useSyncExternalStore } from 'react';

import { hostCall, type HostMessage } from './hostClient.ts';

/**
 * The launcher's own dictionaries (Vietnamese/English), loaded from the host so
 * the panel and the former launcher window share one set of strings.
 */
type HostStrings = {
  language: string;
  languages: Record<string, string>;
  strings: Record<string, string>;
  /** Stamp of the last interactive Setup run whose language the app adopted. */
  installerRun?: string;
};

let current: HostStrings = { language: 'vi', languages: {}, strings: {} };
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(next: HostStrings) {
  current = next;
  for (const listener of listeners) {
    listener();
  }
}

export function loadHostText(force = false): Promise<void> {
  if (!loading || force) {
    loading = hostCall<HostStrings>('i18n').then(publish, () => {
      loading = null;
    });
  }

  return loading;
}

/** Switches the launcher's language; its reply carries the new strings. */
export function setHostLanguage(language: string): Promise<void> {
  return hostCall<HostStrings>('set_language', { language }).then(
    publish,
    () => undefined,
  );
}

export function setHostText(next: HostStrings) {
  publish(next);
}

export function formatHostText(
  strings: Record<string, string>,
  key: string,
  values: Record<string, unknown> = {},
): string {
  if (key === 'host.text') {
    return String(values.text ?? '');
  }
  const template = strings[key] ?? key;

  return template.replace(/\{([a-zA-Z_]+)\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match,
  );
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

export type HostTranslate = {
  (key: string, values?: Record<string, unknown>): string;
  message: (value: HostMessage | null | undefined) => string;
  has: (key: string) => boolean;
};

/** The host language once loaded (null before), with its Setup stamp. */
export function useHostLanguage(): { language: string; installerRun: string } | null {
  const snapshot = useSyncExternalStore(subscribe, () => current);

  return Object.keys(snapshot.languages).length
    ? { language: snapshot.language, installerRun: snapshot.installerRun ?? '' }
    : null;
}

export function useHostText(): {
  ht: HostTranslate;
  language: string;
  languages: Record<string, string>;
} {
  const snapshot = useSyncExternalStore(subscribe, () => current);
  const translate = useCallback(
    (key: string, values?: Record<string, unknown>) =>
      formatHostText(snapshot.strings, key, values),
    [snapshot],
  );
  const ht = Object.assign(translate, {
    message: (value: HostMessage | null | undefined) =>
      value ? formatHostText(snapshot.strings, value.key, value.values) : '',
    has: (key: string) => key in snapshot.strings,
  });

  return { ht, language: snapshot.language, languages: snapshot.languages };
}
