import { useEffect, useRef, useState } from 'react';

import { GridLoader } from '../../../../shared/ui/grid-loader/GridLoader.tsx';

/** Loads quicker than this never flash the loader. */
const SHOW_DELAY_MS = 150;
/** Fade of the contained grid loader (grid-loader.css). */
const EXIT_MS = 460;
/** Indeterminate progress approaches 90 % until the data arrives. */
const EASE_MS = 1500;

interface Props {
  /** Candles for the chart's current symbol and timeframe are on their way. */
  loading: boolean;
  /** Chart background, so the frame never shows the previous chart. */
  background?: string;
  /** Density of the logo grid; a chart frame is smaller than the screen. */
  columns?: number;
}

/**
 * The ZoneTrading logo loader confined to one chart frame. It covers the
 * frame while its data loads, fills the logo once the data is in, then fades.
 */
export function ChartLoader({ loading, background, columns = 64 }: Props) {
  const [visible, setVisible] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [progress, setProgress] = useState(0);
  const started = useRef(0);

  useEffect(() => {
    if (!loading) {
      return;
    }
    let frame = 0;
    const tick = () => {
      const elapsed = performance.now() - started.current;
      setProgress(90 * (1 - Math.exp(-elapsed / EASE_MS)));
      frame = window.setTimeout(tick, 100);
    };
    const show = window.setTimeout(
      () => {
        // The app-wide route loader already covers the first load.
        if (document.documentElement.dataset.routeLoading === 'true') {
          return;
        }
        started.current = performance.now();
        setExiting(false);
        setProgress(0);
        setVisible(true);
        tick();
      },
      visible ? 0 : SHOW_DELAY_MS,
    );

    return () => {
      window.clearTimeout(show);
      window.clearTimeout(frame);
    };
    // `visible` only picks the delay when loading starts again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  useEffect(() => {
    if (!exiting) {
      return;
    }
    const timer = window.setTimeout(() => setVisible(false), EXIT_MS);

    return () => window.clearTimeout(timer);
  }, [exiting]);

  if (!visible) {
    return null;
  }

  return (
    <GridLoader
      contained
      background={background}
      columns={columns}
      // Done: fill the logo; onComplete starts the fade.
      progress={loading ? progress : 100}
      exiting={exiting}
      onComplete={() => {
        if (!loading) {
          setExiting(true);
        }
      }}
    />
  );
}
