import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../src/shared/api/http.ts';
import { sessionStore } from '../../../src/features/auth/session.ts';
import { mergePreferences } from '../../../src/features/account-preferences/merge.ts';
import {
  clearAccountPreferenceMemory,
  getPreference,
  importGuestPreferences,
  preferenceStore,
  setPreference,
  subscribePreferences,
} from '../../../src/features/account-preferences/store.ts';
import { startPreferencesSync } from '../../../src/features/account-preferences/sync.ts';
import type {
  AccountPreferencesDocument,
  AccountPreferencesRecord,
} from '../../../src/features/account-preferences/types.ts';
import { accountTraderValue } from '../../../src/features/terminal/integration/accountPreferences.ts';
import { stripAccountTerminalValues } from '../../../src/features/workspaces/templates.ts';
import type { LayoutDocument } from '../../../src/features/workspaces/types.ts';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../../../src/features/auth/api.ts', () => ({ accountRequest: request }));

const owner = 'preference-account';
const doc = (
  namespaces: AccountPreferencesDocument['namespaces'],
  extra: Record<string, unknown> = {},
): AccountPreferencesDocument => ({ version: 1, namespaces, ...extra });
let server: AccountPreferencesRecord;
let puts: number;

function signIn(id = owner) {
  sessionStore.set({
    user: { id, email: `${id}@example.test` },
    accessToken: 'access',
    refreshToken: 'refresh',
  });
}

async function settle() {
  for (let index = 0; index < 6; index += 1) {
    await vi.advanceTimersByTimeAsync(700);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  clearAccountPreferenceMemory();
  sessionStore.set(null);
  puts = 0;
  server = { revision: 1, document: doc({ sound: { tradeMuted: true } }) };
  request.mockReset().mockImplementation(async (_path: string, options?: RequestInit) => {
    if (options?.method === 'PUT') {
      puts += 1;
      const body = JSON.parse(String(options.body)) as AccountPreferencesRecord;
      if (body.revision !== server.revision) {
        throw new ApiError(409, 'Stale');
      }
      server = {
        revision: server.revision + 1,
        document: structuredClone(body.document),
      };
    }

    return structuredClone(server);
  });
});

afterEach(() => {
  sessionStore.set(null);
  clearAccountPreferenceMemory();
  vi.useRealTimers();
});

describe('account preference merge', () => {
  it('takes the side that changed and keeps unknown namespaces and keys', () => {
    const base = doc({ a: { x: 1, y: 1 } });
    const local = doc({ a: { x: 2, y: 1 } }, { localOnly: true });
    const remote = doc({ a: { x: 1, y: 3 }, future: { z: [1] } }, { remoteOnly: 1 });
    const merged = mergePreferences(base, local, remote);
    expect(merged.conflicts).toEqual([]);
    expect(merged.document).toEqual({
      version: 1,
      localOnly: true,
      remoteOnly: 1,
      namespaces: { a: { x: 2, y: 3 }, future: { z: [1] } },
    });
  });

  it('reports competing edits unless a winner is explicit', () => {
    const base = doc({ a: { x: 1 } });
    const local = doc({ a: { x: 2 } });
    const remote = doc({ a: { x: 3 } });
    expect(mergePreferences(base, local, remote).conflicts).toEqual(['a.x']);
    expect(mergePreferences(base, local, remote, 'local').document.namespaces.a).toEqual({
      x: 2,
    });
    expect(mergePreferences(base, local, remote, 'remote').document.namespaces.a).toEqual(
      { x: 3 },
    );
  });

  it('lets the server win on first load and only fills missing keys locally', () => {
    const merged = mergePreferences(
      null,
      doc({ a: { x: 9, local: true } }),
      doc({ a: { x: 1 } }),
    );
    expect(merged.document.namespaces.a).toEqual({ x: 1, local: true });
  });
});

describe('account preference synchronization', () => {
  it('loads, debounces a revisioned PUT and never echoes applied remote values', async () => {
    signIn();
    const stop = startPreferencesSync(owner, { debounceMs: 10, pollMs: 60_000 });
    await settle();
    expect(getPreference('sound', 'tradeMuted')).toBe(true);
    expect(puts).toBe(0);
    setPreference('panels', 'showRightPanel', false);
    await settle();
    expect(puts).toBe(1);
    expect(server.revision).toBe(2);
    expect(server.document.namespaces.panels).toEqual({ showRightPanel: false });
    expect(preferenceStore(owner).getSyncSnapshot()).toBe('saved');
    stop();
  });

  it('rebases a 409 without overwriting the other device', async () => {
    signIn();
    const stop = startPreferencesSync(owner, { debounceMs: 10, pollMs: 60_000 });
    await settle();
    server = {
      revision: 2,
      document: doc({ sound: { tradeMuted: true }, locale: { language: 'vi' } }),
    };
    setPreference('watchlist', 'favorites', ['XAUUSD']);
    await settle();
    expect(server.revision).toBe(3);
    expect(server.document.namespaces).toEqual({
      sound: { tradeMuted: true },
      locale: { language: 'vi' },
      watchlist: { favorites: ['XAUUSD'] },
    });
    stop();
  });

  it('waits for an explicit choice when both devices changed one value', async () => {
    signIn();
    const stop = startPreferencesSync(owner, { debounceMs: 10, pollMs: 60_000 });
    await settle();
    // Another device muted -> unmuted while this one changed the tab.
    server = {
      revision: 2,
      document: doc({ sound: { tradeMuted: false }, panels: { rightPanelTab: 'dom' } }),
    };
    setPreference('panels', 'rightPanelTab', 'news');
    await settle();
    const store = preferenceStore(owner);
    expect(store.getSyncSnapshot()).toBe('conflict');
    expect(store.getConflicts()).toEqual(['panels.rightPanelTab']);
    const putsBefore = puts;
    await settle();
    expect(puts).toBe(putsBefore);

    store.resolve('local');
    await settle();
    expect(server.document.namespaces).toEqual({
      sound: { tradeMuted: false },
      panels: { rightPanelTab: 'news' },
    });
    expect(store.getSyncSnapshot()).toBe('saved');
    stop();
  });

  it('isolates owners and restores the guest cache on logout', async () => {
    setPreference('locale', 'language', 'vi');
    expect(getPreference('locale', 'language')).toBe('vi');
    const listener = vi.fn();
    const unsubscribe = subscribePreferences(listener);
    signIn();
    expect(listener).toHaveBeenCalled();
    expect(getPreference('locale', 'language')).toBeUndefined();
    const stop = startPreferencesSync(owner, { debounceMs: 10, pollMs: 60_000 });
    await settle();
    // Guest values are never copied into the account automatically.
    expect(server.document.namespaces.locale).toBeUndefined();
    setPreference('locale', 'language', 'en');
    await settle();
    stop();
    signIn('another-account');
    expect(getPreference('locale', 'language')).toBeUndefined();
    sessionStore.set(null);
    expect(getPreference('locale', 'language')).toBe('vi');
    expect(
      JSON.parse(localStorage.getItem(`zonetrading.account-preferences.${owner}`)!)
        .document.namespaces.locale,
    ).toEqual({ language: 'en' });
    unsubscribe();
  });

  it('imports guest legacy values once without overriding guest edits', () => {
    setPreference('sound', 'tradeMuted', false);
    importGuestPreferences({
      sound: { tradeMuted: true },
      panels: { showBottomPanel: false },
    });
    importGuestPreferences({ panels: { showBottomPanel: true } });
    expect(getPreference('sound', 'tradeMuted')).toBe(false);
    expect(getPreference('panels', 'showBottomPanel')).toBe(false);
  });

  it('stops and reports rejected documents instead of retrying them', async () => {
    signIn();
    const stop = startPreferencesSync(owner, { debounceMs: 10, pollMs: 60_000 });
    await settle();
    request.mockImplementation(async (_path: string, options?: RequestInit) => {
      if (options?.method === 'PUT') {
        puts += 1;
        throw new ApiError(413, 'Too large');
      }

      return structuredClone(server);
    });
    setPreference('big', 'value', 'x');
    await settle();
    expect(puts).toBe(1);
    expect(preferenceStore(owner).getSyncSnapshot()).toBe('rejected');
    // Focus/online refreshes must not resend a document Core already rejected.
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    await settle();
    expect(puts).toBe(1);
    expect(preferenceStore(owner).getSyncSnapshot()).toBe('rejected');
    stop();
  });
});

describe('template account value stripping', () => {
  it('keeps workspace trader keys and drops account and one-click values', () => {
    const layout = {
      extensions: {
        terminal: {
          version: 1,
          values: {
            'trader_prefs:u1': JSON.stringify({
              timeZone: 'UTC',
              activeIndicators: '[]',
            }),
            trader_prefs: JSON.stringify({ magnetMode: 'weak' }),
            'opencharts:one-click:1:s:XAUUSD': 'true',
            'chart-layout': '2',
          },
        },
      },
    } as unknown as LayoutDocument;
    expect(stripAccountTerminalValues(layout).extensions?.terminal).toEqual({
      version: 1,
      values: {
        'trader_prefs:u1': JSON.stringify({ activeIndicators: '[]' }),
        'chart-layout': '2',
      },
    });
  });
});

describe('account trader values', () => {
  it('reduces legacy toolbar timeframes to the Core-validated domain', () => {
    expect(accountTraderValue('timeZone', 'UTC')).toBe('UTC');
    expect(accountTraderValue('toolbarTimeframes', '["1m","4h"]')).toBe('["1m","4h"]');
    expect(accountTraderValue('toolbarTimeframes', '["1m","M7","4h"]')).toBe(
      '["1m","4h"]',
    );
    expect(accountTraderValue('toolbarTimeframes', '["M7"]')).toBeUndefined();
    expect(accountTraderValue('toolbarTimeframes', 'not json')).toBeUndefined();
  });
});
