import type { IChartApi } from 'lightweight-charts';

/** Browser zoom can change DPR without changing a chart's CSS dimensions. */
export function observeChartSize(container: HTMLElement, chart: IChartApi) {
  const win = container.ownerDocument.defaultView;
  if (!win) {
    return () => {};
  }

  let frame = 0;
  let disposed = false;
  let width = container.clientWidth;
  let height = container.clientHeight;
  let pixelRatio = win.devicePixelRatio;
  let densityChanged = false;
  let media = win.matchMedia(`(resolution: ${pixelRatio}dppx)`);

  const schedule = () => {
    if (disposed || frame) {
      return;
    }
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      if (
        disposed ||
        !container.isConnected ||
        !container.clientWidth ||
        !container.clientHeight
      ) {
        return;
      }
      const nextWidth = container.clientWidth;
      const nextHeight = container.clientHeight;
      const nextRatio = win.devicePixelRatio;
      if (nextWidth !== width || nextHeight !== height) {
        chart.resize(nextWidth, nextHeight, true);
        width = nextWidth;
        height = nextHeight;
      }
      if (densityChanged || nextRatio !== pixelRatio) {
        // resize() exits early for equal CSS sizes. applyOptions() also invalidates
        // the price/time axes after fancy-canvas has updated their backing bitmaps.
        chart.applyOptions({ width, height });
        media.removeEventListener('change', onDensityChange);
        pixelRatio = nextRatio;
        media = win.matchMedia(`(resolution: ${pixelRatio}dppx)`);
        media.addEventListener('change', onDensityChange);
        densityChanged = false;
      }
    });
  };
  const onDensityChange = () => {
    densityChanged = true;
    schedule();
  };
  const observer = new ResizeObserver(schedule);
  observer.observe(container);
  media.addEventListener('change', onDensityChange);
  win.addEventListener('resize', schedule);
  win.visualViewport?.addEventListener('resize', schedule);
  schedule();

  return () => {
    disposed = true;
    win.cancelAnimationFrame(frame);
    observer.disconnect();
    media.removeEventListener('change', onDensityChange);
    win.removeEventListener('resize', schedule);
    win.visualViewport?.removeEventListener('resize', schedule);
  };
}
