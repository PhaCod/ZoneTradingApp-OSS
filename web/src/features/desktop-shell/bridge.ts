import { useEffect, useRef, useState, type MouseEvent } from 'react';

export type DesktopWindowState = { framed: boolean; maximized: boolean };
export type DesktopWindowCommand = 'minimize' | 'maximize' | 'close';
export type DesktopDragRegion = 'caption' | 'top' | 'top-left' | 'top-right';

/** Actions the ZoneTrading desktop app window exposes to this page (pywebview). */
export type DesktopApi = {
  settings: () => Promise<boolean>;
  update: () => Promise<boolean>;
  guide: () => Promise<boolean>;
  version: () => Promise<string>;
  window_command: (name: DesktopWindowCommand) => Promise<boolean>;
  window_begin: (region: DesktopDragRegion) => Promise<boolean>;
  window_state: () => Promise<DesktopWindowState>;
};

type DesktopWindow = Window & { pywebview?: { api?: Partial<DesktopApi> } };

const REQUIRED = [
  'settings',
  'update',
  'guide',
  'window_command',
  'window_begin',
  'window_state',
] as const;

function readApi(): DesktopApi | null {
  const api = (window as DesktopWindow).pywebview?.api;

  return api && REQUIRED.every((name) => typeof api[name] === 'function')
    ? (api as DesktopApi)
    : null;
}

/** The desktop app API, or null in an ordinary browser (including Share links). */
export function useDesktopApi(): DesktopApi | null {
  const [api, setApi] = useState<DesktopApi | null>(readApi);
  useEffect(() => {
    if (api) {
      return;
    }
    const ready = () => setApi(readApi());
    window.addEventListener('pywebviewready', ready);

    return () => window.removeEventListener('pywebviewready', ready);
  }, [api]);

  return api;
}

/** Native frame state; re-read whenever the viewport changes (maximise/restore). */
export function useDesktopWindowState(api: DesktopApi | null): DesktopWindowState {
  const [state, setState] = useState<DesktopWindowState>({
    framed: false,
    maximized: false,
  });
  useEffect(() => {
    if (!api) {
      return;
    }
    let alive = true;
    const read = () =>
      void api.window_state().then(
        (next) => alive && setState(next),
        () => undefined,
      );
    read();
    window.addEventListener('resize', read);

    return () => {
      alive = false;
      window.removeEventListener('resize', read);
    };
  }, [api]);

  return state;
}

const INTERACTIVE =
  'button, a, input, textarea, select, [role="button"], [role="tab"], [role="menuitem"], [contenteditable="true"], [data-no-window-drag]';

const DOUBLE_CLICK_MS = 450;

/**
 * Lets the empty parts of a navbar act as the window's title bar: drag to move
 * (with Aero Snap), double-click to maximise or restore. Controls keep working.
 * The native move loop swallows the page's mouseup, so double-clicks are timed
 * here instead of relying on the dblclick event.
 */
export function useDesktopTitleBar() {
  const api = useDesktopApi();
  const lastPress = useRef(Number.NEGATIVE_INFINITY);

  return api
    ? {
        onMouseDown: (event: MouseEvent<HTMLElement>) => {
          if (event.button !== 0 || (event.target as Element).closest(INTERACTIVE)) {
            return;
          }
          const now = event.timeStamp;
          if (now - lastPress.current < DOUBLE_CLICK_MS) {
            lastPress.current = Number.NEGATIVE_INFINITY;
            void api.window_command('maximize');

            return;
          }
          lastPress.current = now;
          void api.window_begin('caption');
        },
      }
    : {};
}
