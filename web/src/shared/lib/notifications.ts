export interface NotificationPayload {
  type: 'info' | 'success' | 'warning' | 'error';
  title: string;
  message: string;
  durationMs?: number;
  scope?: string;
  action?: { label: string; onPress: () => void };
}

export interface AppNotification extends NotificationPayload {
  id: number;
}
type Options = Pick<NotificationPayload, 'durationMs' | 'scope' | 'action'>;
let snapshot: readonly AppNotification[] = [];
let sequence = 0;
const listeners = new Set<() => void>();
const events = new Set<(notification: NotificationPayload) => void>();
const notify = () => {
  for (const listener of listeners) {
    listener();
  }
};

export const notifications = {
  getSnapshot: () => snapshot,
  subscribeChanges(listener: () => void) {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  },
  subscribe(listener: (notification: NotificationPayload) => void) {
    events.add(listener);

    return () => {
      events.delete(listener);
    };
  },
  fire(
    type: NotificationPayload['type'],
    title: string,
    message: string,
    options?: Options,
  ) {
    const payload = { type, title, message, ...options };
    const previous = snapshot.find((item) =>
      options?.scope
        ? item.scope === options.scope
        : item.type === type && item.title === title && item.message === message,
    );
    const item = { ...payload, id: previous?.id ?? ++sequence };
    snapshot = [...snapshot.filter((value) => value.id !== item.id), item].slice(-3);
    notify();
    for (const listener of events) {
      listener(payload);
    }
  },
  dismiss(id: number) {
    if (!snapshot.some((item) => item.id === id)) {
      return;
    }
    snapshot = snapshot.filter((item) => item.id !== id);
    notify();
  },
  dismissScope(scope: string) {
    if (!snapshot.some((item) => item.scope === scope)) {
      return;
    }
    snapshot = snapshot.filter((item) => item.scope !== scope);
    notify();
  },
  clear() {
    if (!snapshot.length) {
      return;
    }
    snapshot = [];
    notify();
  },
  success(title: string, message: string, options?: Options) {
    notifications.fire('success', title, message, options);
  },
  error(title: string, message: string, options?: Options) {
    notifications.fire('error', title, message, options);
  },
  info(title: string, message: string, options?: Options) {
    notifications.fire('info', title, message, options);
  },
  warning(title: string, message: string, options?: Options) {
    notifications.fire('warning', title, message, options);
  },
};
