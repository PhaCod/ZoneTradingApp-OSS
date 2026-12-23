import {
  samePreference,
  type AccountPreferencesDocument,
  type PreferenceNamespace,
  type PreferenceValue,
} from './types.ts';

export interface PreferenceMerge {
  document: AccountPreferencesDocument;
  /** `namespace.key` leaves changed differently on both sides since `base`. */
  conflicts: string[];
}

type Winner = 'none' | 'local' | 'remote';

function extensions(document: AccountPreferencesDocument) {
  return Object.fromEntries(
    Object.entries(document).filter(([key]) => key !== 'version' && key !== 'namespaces'),
  );
}

/**
 * Three-way merge by `namespace.key` leaf. A side that did not change since `base`
 * yields to the other side; competing changes are conflicts and are never resolved
 * silently unless `prefer` names the winner explicitly. Without a base (first load)
 * the server wins and local values only fill keys the server does not have.
 */
export function mergePreferences(
  base: AccountPreferencesDocument | null,
  local: AccountPreferencesDocument,
  remote: AccountPreferencesDocument,
  prefer: Winner = 'none',
): PreferenceMerge {
  const conflicts: string[] = [];
  const namespaces: Record<string, PreferenceNamespace> = {};
  const names = new Set([
    ...Object.keys(remote.namespaces),
    ...Object.keys(local.namespaces),
    ...Object.keys(base?.namespaces ?? {}),
  ]);
  for (const name of names) {
    const remoteValues = remote.namespaces[name] ?? {};
    const localValues = local.namespaces[name] ?? {};
    const baseValues = base?.namespaces[name] ?? {};
    const merged: PreferenceNamespace = {};
    const keys = new Set([
      ...Object.keys(remoteValues),
      ...Object.keys(localValues),
      ...Object.keys(baseValues),
    ]);
    for (const key of keys) {
      const theirs = remoteValues[key];
      const ours = localValues[key];
      let value: PreferenceValue | undefined;
      if (!base) {
        value = theirs !== undefined ? theirs : ours;
      } else if (samePreference(ours, theirs)) {
        value = theirs;
      } else if (samePreference(ours, baseValues[key])) {
        value = theirs;
      } else if (samePreference(theirs, baseValues[key])) {
        value = ours;
      } else if (prefer === 'local') {
        value = ours;
      } else {
        if (prefer !== 'remote') {
          conflicts.push(`${name}.${key}`);
        }
        value = theirs;
      }
      if (value !== undefined) {
        merged[key] = value;
      }
    }
    if (Object.keys(merged).length || name in remote.namespaces) {
      namespaces[name] = merged;
    }
  }

  return {
    document: {
      ...extensions(local),
      ...extensions(remote),
      version: 1,
      namespaces,
    },
    conflicts,
  };
}
