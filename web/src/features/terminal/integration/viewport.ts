import type { IChartApi, Time } from 'lightweight-charts';
import { terminalReloadEvent, terminalStorage } from './storage.ts';

export function restoreTerminalViewport(chart: IChartApi, paneId: string) {
  const text = terminalStorage.getItem(`zonetrading:viewport:${paneId}`);
  if (!text) {
    return false;
  }
  try {
    const range = JSON.parse(text) as { from: number; to: number };
    if (
      !Number.isFinite(range.from) ||
      !Number.isFinite(range.to) ||
      range.from >= range.to
    ) {
      return false;
    }
    chart.timeScale().setVisibleRange({ from: range.from as Time, to: range.to as Time });

    return true;
  } catch {
    return false;
  }
}

export function observeTerminalViewport(chart: IChartApi, paneId: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let remoteFrame = 0;
  let applyingRemote = false;
  const save = () => {
    const range = chart.timeScale().getVisibleRange();
    if (range && typeof range.from === 'number' && typeof range.to === 'number') {
      terminalStorage.setItem(`zonetrading:viewport:${paneId}`, JSON.stringify(range));
    }
  };
  const onChange = () => {
    clearTimeout(timer);
    if (applyingRemote) {
      return;
    }
    timer = setTimeout(save, 140);
  };
  const reload = () => {
    clearTimeout(timer);
    cancelAnimationFrame(remoteFrame);
    applyingRemote = true;
    remoteFrame = requestAnimationFrame(() => {
      restoreTerminalViewport(chart, paneId);
      applyingRemote = false;
    });
  };
  window.addEventListener(terminalReloadEvent, reload);
  chart.timeScale().subscribeVisibleTimeRangeChange(onChange);

  return () => {
    clearTimeout(timer);
    cancelAnimationFrame(remoteFrame);
    window.removeEventListener(terminalReloadEvent, reload);
    chart.timeScale().unsubscribeVisibleTimeRangeChange(onChange);
  };
}
