import { useLayoutEffect } from 'react';
import { useSession } from '../auth/session.ts';
import { styleStore } from './store.ts';
import {
  getThemeSnapshot,
  setThemePreference,
  setThemeStorageOwner,
  subscribeTheme,
} from '../../shared/theme/theme.ts';
import {
  getAppearanceSnapshot,
  setAppearance,
  setAppearanceOwner,
  subscribeAppearance,
} from '../../shared/theme/appearance.ts';
import { type AccountAppearance } from '../../shared/theme/account-appearance.ts';

const snapshot = (): AccountAppearance => ({
  ...getAppearanceSnapshot(),
  preference: getThemeSnapshot().preference,
});

function apply(value: AccountAppearance) {
  setThemePreference(value.preference);
  setAppearance({ accent: value.accent, preset: value.preset, vibrant: value.vibrant });
}

/** Reuses the revision-checked account profile; remote application never echoes a write. */
export function useAccountAppearanceSync() {
  const owner = useSession()?.user.id;
  useLayoutEffect(() => {
    setThemeStorageOwner(owner);
    setAppearanceOwner(owner);
    if (!owner) {
      return;
    }
    const store = styleStore(owner);
    let applying = false;
    let applied = '';
    const restore = () => {
      const record = store.getSnapshot();
      const remote = record.document.applicationAppearance;
      if (!remote) {
        // An unset account uses System/defaults without an initialization write.
        // Otherwise that write can conflict with an unrelated chart-color edit.
        return;
      }
      const signature = JSON.stringify(remote);
      if (applied === signature) {
        return;
      }
      applied = signature;
      applying = true;
      apply(remote);
      applying = false;
    };
    const changed = () => {
      if (applying) {
        return;
      }
      const value = snapshot();
      const signature = JSON.stringify(value);
      if (applied === signature) {
        return;
      }
      applied = signature;
      const record = store.getSnapshot();
      store.set({
        ...record,
        document: { ...record.document, applicationAppearance: value },
        dirty: true,
      });
    };
    const unsubscribeStore = store.subscribe(restore);
    const unsubscribeSync = store.subscribeSync(restore);
    restore();
    const unsubscribeTheme = subscribeTheme(changed);
    const unsubscribeAppearance = subscribeAppearance(changed);

    return () => {
      unsubscribeStore();
      unsubscribeSync();
      unsubscribeTheme();
      unsubscribeAppearance();
    };
  }, [owner]);
}
