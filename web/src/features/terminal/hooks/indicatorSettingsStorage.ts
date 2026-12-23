import { terminalStorage } from '../integration/storage.ts';
/** Reads the current shared value, migrating the first legacy pane value if needed. */
export function readIndicatorSettings(
  prefix: string,
  localPrefix?: string,
): string | null {
  const read = (namespace: string) => {
    const shared = terminalStorage.getItem(`${namespace}:single`);
    if (shared !== null) {
      return shared;
    }
    // Older versions stored each pane separately. Pick a stable first pane so
    // switching layouts or mounting panes in a different order cannot change it.
    const legacy = terminalStorage
      .keys()
      .filter((key) => key.startsWith(`${namespace}:chart-`))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

    return legacy.length ? terminalStorage.getItem(legacy[0]!) : null;
  };

  return (
    read(prefix) ?? (localPrefix && localPrefix !== prefix ? read(localPrefix) : null)
  );
}
