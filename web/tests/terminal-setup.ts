import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { configureTerminalAppearance } from '../src/features/terminal/integration/appearance.ts';
import { defaultChartStyle, parseChartStyle } from '../src/features/chart-style/types.ts';
import { clearAccountPreferenceMemory } from '../src/features/account-preferences/store.ts';

beforeEach(() => {
  let style = { ...defaultChartStyle };
  const update = (patch: Partial<typeof style>) => {
    style = parseChartStyle({ ...style, ...patch });
    configureTerminalAppearance(style, update);
  };
  configureTerminalAppearance(style, update);
});

// Account preferences keep page-memory stores per owner; isolate every test.
function resetAccountPreferences() {
  clearAccountPreferenceMemory();
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('zonetrading.account-preferences.')) {
      localStorage.removeItem(key);
    }
  }
}

beforeEach(resetAccountPreferences);
afterEach(cleanup);
afterEach(resetAccountPreferences);
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// jsdom does not implement the browser's pointer-capture lifecycle.
const captures = new WeakMap<HTMLElement, Set<number>>();
HTMLElement.prototype.setPointerCapture = function (id) {
  const ids = captures.get(this) ?? new Set<number>();
  ids.add(id);
  captures.set(this, ids);
};
HTMLElement.prototype.hasPointerCapture = function (id) {
  return captures.get(this)?.has(id) ?? false;
};
HTMLElement.prototype.releasePointerCapture = function (id) {
  captures.get(this)?.delete(id);
};
