import { useEffect, useRef, useState } from 'react';

import { hostCall, readWindowLayout } from '../../host/hostClient.ts';
import { signInHostAccount } from '../../host/hostSignIn.ts';
import { loadHostText } from '../../host/hostText.ts';
import { useLanguageSync } from '../../host/languageSync.ts';
import { appPanel, useAppPanel } from '../../host/panelStore.ts';
import type { HostSnapshot } from '../../host/types.ts';
import { AppPanel } from '../app-panel/AppPanel.tsx';

const SNAPSHOT_MS = 1500;
const LAYOUT_MS = 1000;
const SEEN_KEY = 'zonetrading.panelRequests';

function seenRequests(): number {
  try {
    return Number(sessionStorage.getItem(SEEN_KEY) ?? '0') || 0;
  } catch {
    return 0;
  }
}

/**
 * Runs only inside the app window on the host machine: signs the host account
 * in, keeps the launcher state, opens the panel when the tray/launcher asks and
 * keeps MT5 windows tiled beside the maximised app.
 */
export function DesktopHost() {
  const { open } = useAppPanel();
  const [snapshot, setSnapshot] = useState<HostSnapshot | null>(null);
  const arrange = snapshot?.arrange ?? true;
  const prompted = useRef(false);
  useLanguageSync();

  useEffect(() => {
    void loadHostText();
    void signInHostAccount().catch(() => undefined);
  }, []);

  useEffect(() => {
    let alive = true;
    const read = () =>
      void hostCall<HostSnapshot>('snapshot').then(
        (next) => {
          if (!alive) {
            return;
          }
          setSnapshot(next);
          if (next.panelRequests > seenRequests()) {
            try {
              sessionStorage.setItem(SEEN_KEY, String(next.panelRequests));
            } catch {
              /* Opened once more at most. */
            }
            appPanel.open();
          }
          const needsPanel = next.wizard || next.pendingPasswords.length > 0;
          if (needsPanel && !prompted.current) {
            prompted.current = true;
            appPanel.open(next.pendingPasswords.length ? 'mt5' : 'server');
          }
          if (!needsPanel) {
            prompted.current = false;
          }
        },
        () => undefined,
      );
    read();
    const timer = window.setInterval(read, SNAPSHOT_MS);

    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    // Keeps MT5 windows tiled beside the maximised app; the panel ignores it.
    const read = () => void readWindowLayout(arrange);
    read();
    const timer = window.setInterval(read, LAYOUT_MS);

    return () => window.clearInterval(timer);
  }, [arrange]);

  return open ? <AppPanel snapshot={snapshot} /> : null;
}
