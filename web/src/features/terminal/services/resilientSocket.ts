import type { ConnectionState } from './ws.ts';

export type ResilientSocket = ReturnType<typeof startResilientSocket>;

/** Server streams must send a heartbeat at least every five seconds when idle. */
export function startResilientSocket(options: {
  /** A function is re-evaluated on every connect (e.g. a compatibility fallback). */
  url: string | (() => string);
  onMessage: (message: Record<string, unknown>) => void;
  onOpen?: () => void;
  onState?: (state: ConnectionState) => void;
  onClosedBeforeOpen?: () => void;
}) {
  let socket: WebSocket | null = null;
  let stopped = false;
  let opened = false;
  let lastActivity = Date.now();
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let state: ConnectionState | null = null;
  const setState = (next: ConnectionState) => {
    if (state === next) {
      return;
    }
    state = next;
    options.onState?.(next);
  };
  const retire = () => {
    const previous = socket;
    socket = null;
    opened = false;
    if (!previous) {
      return;
    }
    previous.onopen = previous.onmessage = previous.onclose = previous.onerror = null;
    try {
      previous.close();
    } catch {
      /* Already unusable. */
    }
  };
  const schedule = () => {
    if (stopped) {
      return;
    }
    retire();
    setState('reconnecting');
    if (retry || navigator.onLine === false) {
      return;
    }
    const delay = Math.min(10_000, 1_000 * 2 ** Math.min(failures++, 4));
    retry = setTimeout(() => {
      retry = undefined;
      connect();
    }, delay);
  };
  const connect = () => {
    if (stopped || socket || navigator.onLine === false) {
      return;
    }
    setState(failures ? 'reconnecting' : 'connecting');
    lastActivity = Date.now();
    let current: WebSocket;
    try {
      current = new WebSocket(
        typeof options.url === 'function' ? options.url() : options.url,
      );
    } catch {
      schedule();

      return;
    }
    socket = current;
    current.onopen = () => {
      if (stopped || socket !== current) {
        return;
      }
      opened = true;
      lastActivity = Date.now();
      setState('connected');
      options.onOpen?.();
    };
    current.onmessage = (event) => {
      if (stopped || socket !== current) {
        return;
      }
      let message: unknown;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!message || typeof message !== 'object' || Array.isArray(message)) {
        return;
      }
      lastActivity = Date.now();
      failures = 0;
      options.onMessage(message as Record<string, unknown>);
    };
    current.onclose = current.onerror = () => {
      if (!stopped && socket === current) {
        if (!opened) {
          options.onClosedBeforeOpen?.();
        }
        schedule();
      }
    };
  };
  const reconnect = () => {
    if (stopped || navigator.onLine === false) {
      return;
    }
    if (retry) {
      clearTimeout(retry);
    }
    retry = undefined;
    retire();
    connect();
  };
  const resume = () => {
    if (document.hidden || navigator.onLine === false) {
      return;
    }
    if (!socket || Date.now() - lastActivity >= (opened ? 15_000 : 10_000)) {
      reconnect();
    }
  };
  const offline = () => {
    if (retry) {
      clearTimeout(retry);
    }
    retry = undefined;
    retire();
    setState('disconnected');
  };
  const watchdog = setInterval(() => {
    if (document.hidden || navigator.onLine === false) {
      return;
    }
    if (socket && Date.now() - lastActivity >= (opened ? 15_000 : 10_000)) {
      schedule();
    } else if (!socket && !retry) {
      connect();
    }
  }, 2_000);
  window.addEventListener('online', resume);
  window.addEventListener('offline', offline);
  document.addEventListener('visibilitychange', resume);
  setState(navigator.onLine === false ? 'disconnected' : 'connecting');
  // Defer opening so onOpen can safely refer to the returned controller.
  retry = setTimeout(() => {
    retry = undefined;
    connect();
  }, 0);

  return {
    send(message: unknown) {
      if (!socket || !opened) {
        return false;
      }
      try {
        socket.send(JSON.stringify(message));

        return true;
      } catch {
        schedule();

        return false;
      }
    },
    reconnect,
    stop() {
      stopped = true;
      if (retry) {
        clearTimeout(retry);
      }
      clearInterval(watchdog);
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', resume);
      retire();
      setState('disconnected');
    },
  };
}
