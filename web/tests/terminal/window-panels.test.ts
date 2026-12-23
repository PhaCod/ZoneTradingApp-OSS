import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import {
  clearAccountPreferenceMemory,
  getPreference,
  importGuestPreferences,
  setPreference,
} from '../../src/features/account-preferences/store.ts';
import { isBooleanPreference } from '../../src/features/terminal/integration/accountPreferences.ts';
import { useWindowPanelPreference } from '../../src/features/terminal/integration/windowPanels.ts';

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  clearAccountPreferenceMemory();
  importGuestPreferences({ panels: { showRightPanel: true } });
});

const useRightPanel = () =>
  useWindowPanelPreference('showRightPanel', true, isBooleanPreference);

it('keeps right-panel visibility per window while seeding new windows', () => {
  const first = renderHook(useRightPanel);
  expect(first.result.current[0]).toBe(true);
  // Another window (same account) closes its panel: this window is unaffected.
  act(() => setPreference('panels', 'showRightPanel', false));
  expect(first.result.current[0]).toBe(true);
  // This window's own toggle is kept and also becomes the default for new windows.
  act(() => first.result.current[1](false));
  expect(first.result.current[0]).toBe(false);
  expect(getPreference('panels', 'showRightPanel')).toBe(false);
  act(() => setPreference('panels', 'showRightPanel', true));
  expect(first.result.current[0]).toBe(false);
  // A reload of the same window restores its own state.
  first.unmount();
  expect(renderHook(useRightPanel).result.current[0]).toBe(false);
  // A newly opened window (empty sessionStorage) starts from the account default.
  window.sessionStorage.clear();
  expect(renderHook(useRightPanel).result.current[0]).toBe(true);
});
