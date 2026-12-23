import { useSyncExternalStore } from 'react';

import { createPreferenceStore } from '../lib/externalStore.ts';
import { useGlobalDesign } from './globalDesign.ts';
import { cachedPreferenceOwner } from './storage-owner.ts';

export const colorPresets = [
  { id: 'default', name: 'Default', color: '#006fee', gradient: '#38bdf8, #2847ed' },
  { id: 'sky', name: 'Sky', color: '#0ea5e9', gradient: '#67e8f9, #1682ed' },
  { id: 'lavender', name: 'Lavender', color: '#a855f7', gradient: '#f0abfc, #981ce7' },
  { id: 'mint', name: 'Mint', color: '#14b8a6', gradient: '#6ee7b7, #0d9488' },
  { id: 'netflix', name: 'Netflix', color: '#e50914', gradient: '#ff959b, #e50914' },
  { id: 'uber', name: 'Uber', color: '#78716c', gradient: '#a8a29e, #292524' },
  { id: 'spotify', name: 'Spotify', color: '#1db954', gradient: '#6ee7b7, #087f42' },
  { id: 'coinbase', name: 'Coinbase', color: '#1652f0', gradient: '#60a5fa, #2339b1' },
  { id: 'airbnb', name: 'Airbnb', color: '#ff5a5f', gradient: '#fda4af, #ef3340' },
  { id: 'discord', name: 'Discord', color: '#5865f2', gradient: '#9585ff, #432cce' },
  { id: 'rabbit', name: 'Rabbit', color: '#f97316', gradient: '#fde68a, #fa4818' },
] as const;

export interface Appearance {
  preset: string;
  accent: string;
  vibrant: boolean;
}

const initial: Appearance = {
  preset: 'default',
  accent: '#006fee',
  vibrant: false,
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

function createAppearanceStore(owner?: string) {
  return createPreferenceStore<Appearance>(
    owner ? `zonetrading.appearance.${owner}` : 'zonetrading.appearance',
    initial,
    (value) => {
      if (!isObject(value)) {
        return initial;
      }

      return {
        preset: typeof value.preset === 'string' ? value.preset : initial.preset,
        accent:
          typeof value.accent === 'string' && /^#[\da-f]{6}$/i.test(value.accent)
            ? value.accent
            : initial.accent,
        vibrant: value.vibrant === true,
      };
    },
  );
}

let store = createAppearanceStore(cachedPreferenceOwner());
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) {
    listener();
  }
};
let unsubscribe = store.subscribe(notify);

export function setAppearanceOwner(owner?: string) {
  unsubscribe();
  store = createAppearanceStore(owner);
  unsubscribe = store.subscribe(notify);
  notify();
}

export const getAppearanceSnapshot = () => store.getSnapshot();
export const subscribeAppearance = (listener: () => void) => {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
};
export const setAppearance = (value: Appearance) => store.set(value);

export function accentForeground(hex: string): string {
  const rgb = [1, 3, 5]
    .map((start) => parseInt(hex.slice(start, start + 2), 16) / 255)
    .map((channel) =>
      channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
    );
  const luminance = rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722;

  return luminance > 0.179 ? '#101014' : '#ffffff';
}

export function useAppearance() {
  const value = useSyncExternalStore(subscribeAppearance, getAppearanceSnapshot);
  const design = useGlobalDesign();

  return {
    ...value,
    ...design.document,
    update: (patch: Partial<Appearance>) =>
      store.set({ ...store.getSnapshot(), ...patch }),
    reset: () => store.set(initial),
  };
}
