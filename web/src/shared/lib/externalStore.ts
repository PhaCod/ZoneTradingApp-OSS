/** Small browser preference store; no application state framework. */
export function createPreferenceStore<T>(
  key: string,
  fallback: T,
  parse: (value: unknown) => T,
) {
  const read = () => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');

      return value === null ? fallback : parse(value);
    } catch {
      return fallback;
    }
  };
  let current = read();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) {
      listener();
    }
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) {
      current = read();
      notify();
    }
  };

  return {
    getSnapshot: () => current,
    set(value: T) {
      current = value;
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch {
        /* Session preferences still work. */
      }
      notify();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        current = read();
        window.addEventListener('storage', onStorage);
      }

      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          window.removeEventListener('storage', onStorage);
        }
      };
    },
  };
}
