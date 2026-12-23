import { useSyncExternalStore } from 'react';

function currentPath() {
  return location.pathname.replace(/\/$/, '') || '/';
}

/** Paths that are no longer product routes; they redirect to the chart. */
function isChartAlias(value: string) {
  return value === '/' || value === '/ui-lab' || value.startsWith('/ui-lab/');
}

function resolvePath() {
  const value = currentPath();
  if (!isChartAlias(value)) {
    return value;
  }
  history.replaceState(null, '', `/chart${location.search}`);

  return '/chart';
}

let path = resolvePath();

const listeners = new Set<() => void>();

function update() {
  path = resolvePath();
  for (const listener of listeners) {
    listener();
  }
}

export function navigate(href: string) {
  const url = new URL(href, location.href);
  if (url.origin !== location.origin) {
    location.assign(href);

    return;
  }
  if (url.pathname === path && url.search === location.search) {
    return;
  }
  history.pushState(null, '', url);
  update();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener('popstate', update);
  }

  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      window.removeEventListener('popstate', update);
    }
  };
}

export function useNavigation() {
  return { path: useSyncExternalStore(subscribe, () => path), navigate };
}
