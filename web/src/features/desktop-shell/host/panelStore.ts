import { useSyncExternalStore } from 'react';

/** Open state of the app panel (the former launcher window) in this page. */
export type PanelTab =
  'server' | 'mt5' | 'users' | 'share' | 'data' | 'settings' | 'logs';

type PanelState = { open: boolean; tab: PanelTab; updateRequest: number };

let state: PanelState = { open: false, tab: 'server', updateRequest: 0 };
const listeners = new Set<() => void>();

function set(next: Partial<PanelState>) {
  state = { ...state, ...next };
  for (const listener of listeners) {
    listener();
  }
}

export const appPanel = {
  getSnapshot: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);

    return () => listeners.delete(listener);
  },
  open(tab?: PanelTab) {
    set({ open: true, ...(tab ? { tab } : {}) });
  },
  close() {
    set({ open: false });
  },
  toggle() {
    set({ open: !state.open });
  },
  setTab(tab: PanelTab) {
    set({ tab });
  },
  /** Opens the panel and starts "update from a newer Setup". */
  requestUpdate() {
    set({ open: true, tab: 'server', updateRequest: state.updateRequest + 1 });
  },
};

export function useAppPanel() {
  return useSyncExternalStore(appPanel.subscribe, appPanel.getSnapshot);
}
