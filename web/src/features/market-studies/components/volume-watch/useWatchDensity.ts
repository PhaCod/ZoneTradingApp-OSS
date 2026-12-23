import { useEffect, useState, type RefObject } from 'react';
import { watchDensity, type WatchDensity } from './density.ts';

export function useWatchDensity(
  panelRef: RefObject<HTMLElement | null>,
  rows: number,
  fixedSize: boolean,
) {
  const [density, setDensity] = useState<WatchDensity>('normal');
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) {
      return;
    }
    const measure = () =>
      setDensity(watchDensity(panel.clientWidth, panel.clientHeight, rows, fixedSize));
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    measure();

    return () => observer.disconnect();
  }, [panelRef, rows, fixedSize]);

  return density;
}
