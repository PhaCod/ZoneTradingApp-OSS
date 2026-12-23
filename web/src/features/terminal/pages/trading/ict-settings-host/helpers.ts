const OPEN_EVENT = 'open-ict-settings';

export function openIctSettings(scope: string) {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: scope }));
}
