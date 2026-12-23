import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from 'react';

import {
  currentPreferenceOwner,
  preferencesSettled,
  subscribePreferences,
} from '../../account-preferences/store.ts';
import type { PreferenceValue } from '../../account-preferences/types.ts';
import { useTerminalPreference } from './accountPreferences.ts';

/**
 * Panel layout is per browser window: two windows of the same account (for example
 * one per monitor) open and close their panels independently. Each window pins its
 * state in sessionStorage (per tab, survives reloads). The account preference is
 * still written, but only seeds windows that have not pinned a value yet.
 */
const PREFIX = 'zt.window-panels';

function readPinned<T>(storageKey: string, accept: (value: unknown) => value is T) {
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    const value: unknown = raw === null ? undefined : JSON.parse(raw);

    return accept(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function writePinned(storageKey: string, value: PreferenceValue) {
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    /* Storage may be unavailable (private mode quota); the state stays in memory. */
  }
}

export function useWindowPanelPreference<T extends PreferenceValue>(
  key: string,
  fallback: T,
  accept: (value: unknown) => value is T,
): [T, Dispatch<SetStateAction<T>>] {
  const [account, setAccount] = useTerminalPreference('panels', key, fallback, accept);
  const owner = useSyncExternalStore(subscribePreferences, currentPreferenceOwner);
  const settled = useSyncExternalStore(subscribePreferences, preferencesSettled);
  const storageKey = `${PREFIX}:${owner}:${key}`;
  const [pinned, setPinned] = useState<{ storageKey: string; value: T | undefined }>(
    () => ({ storageKey, value: readPinned(storageKey, accept) }),
  );
  const current =
    pinned.storageKey === storageKey ? pinned.value : readPinned(storageKey, accept);
  if (pinned.storageKey !== storageKey) {
    setPinned({ storageKey, value: current });
  }
  const value = current ?? account;
  const latest = useRef(value);
  latest.current = value;

  // Until this window has its own state it follows the account default; once the
  // account preferences have loaded, the window keeps that value as its own.
  useEffect(() => {
    if (current === undefined && settled) {
      writePinned(storageKey, account);
      setPinned({ storageKey, value: account });
    }
  }, [account, current, settled, storageKey]);

  const update = useCallback(
    (next: SetStateAction<T>) => {
      const resolved =
        typeof next === 'function' ? (next as (previous: T) => T)(latest.current) : next;
      latest.current = resolved;
      writePinned(storageKey, resolved);
      setPinned({ storageKey, value: resolved });
      // New windows open with the most recent choice.
      setAccount(resolved);
    },
    [setAccount, storageKey],
  );

  return [value, update];
}
