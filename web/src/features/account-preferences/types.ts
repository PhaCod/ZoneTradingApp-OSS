/** JSON values accepted inside an account preference namespace. */
export type PreferenceValue =
  | string
  | number
  | boolean
  | null
  | PreferenceValue[]
  | { [key: string]: PreferenceValue };

export type PreferenceNamespace = Record<string, PreferenceValue>;

/**
 * Version 1 account preferences: `namespaces[ns][key]`. Unknown top-level keys and
 * unknown namespaces are preserved so newer clients never lose each other's data.
 */
export interface AccountPreferencesDocument {
  version: 1;
  namespaces: Record<string, PreferenceNamespace>;
  [extension: string]: unknown;
}

export interface AccountPreferencesRecord {
  revision: number;
  document: AccountPreferencesDocument;
}

/** Bounded like Core: keep the request below the 256 KB server cap. */
export const MAX_PREFERENCES_BYTES = 256 * 1024;
const NAMESPACE_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

export function emptyPreferences(): AccountPreferencesDocument {
  return { version: 1, namespaces: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function isPreferenceNamespaceName(namespace: string): boolean {
  return NAMESPACE_PATTERN.test(namespace);
}

export function isPreferenceKey(key: string): boolean {
  // eslint-disable-next-line no-control-regex
  return key.length >= 1 && key.length <= 200 && !/[\u0000-\u001f]/.test(key);
}

/** Drops malformed namespaces/keys; never throws on untrusted cache or server data. */
export function parsePreferences(value: unknown): AccountPreferencesDocument {
  if (!isRecord(value) || value.version !== 1) {
    return emptyPreferences();
  }
  const namespaces: Record<string, PreferenceNamespace> = {};
  if (isRecord(value.namespaces)) {
    for (const [namespace, entries] of Object.entries(value.namespaces)) {
      if (!isPreferenceNamespaceName(namespace) || !isRecord(entries)) {
        continue;
      }
      const clean: PreferenceNamespace = {};
      for (const [key, entry] of Object.entries(entries)) {
        if (isPreferenceKey(key) && entry !== undefined) {
          clean[key] = entry as PreferenceValue;
        }
      }
      namespaces[namespace] = clean;
    }
  }

  return { ...value, version: 1, namespaces };
}

/** Key-order independent JSON identity for preference comparison. */
export function stableJson(value: unknown): string {
  if (value === undefined) {
    return 'undefined';
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(',')}}`;
  }

  return JSON.stringify(value);
}

export function samePreference(left: unknown, right: unknown): boolean {
  return left === right || stableJson(left) === stableJson(right);
}
