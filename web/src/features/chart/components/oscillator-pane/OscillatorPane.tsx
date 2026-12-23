import { useEffect, useRef } from 'react';
import {
  ColorType,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';

import type { IndicatorPlot } from '../../../indicators/contracts.ts';
import type { createTimeRangeLink } from '../../timeRangeLink.ts';
import { setPlotData } from '../../adapters/plotData.ts';
import { observeChartSize } from '../../adapters/observeChartSize.ts';
import { useGlobalChartStyle } from '../../../chart-style/store.ts';
import './oscillator-pane.css';

export function OscillatorPane({
  label,
  plots,
  theme,
  link,
  background,
}: {
  label: string;
  plots: readonly IndicatorPlot[];
  theme: 'light' | 'dark';
  link: ReturnType<typeof createTimeRangeLink>;
  background?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const native = useRef<IChartApi | null>(null);
  const lines = useRef(new Map<string, ISeriesApi<'Line'>>());
  const { style } = useGlobalChartStyle();
  useEffect(() => {
    if (!container.current) {
      return;
    }
    const element = container.current;
    const chart = createChart(element, {
      width: element.clientWidth,
      height: element.clientHeight,
      handleScroll: false,
      handleScale: false,
      timeScale: { visible: false },
      rightPriceScale: { minimumWidth: 72 },
      layout: { fontFamily: 'Inter Variable, sans-serif', fontSize: 10 },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
    });
    native.current = chart;
    const stopObservingSize = observeChartSize(element, chart);
    const series = lines.current;

    return () => {
      stopObservingSize();
      chart.remove();
      series.clear();
      native.current = null;
    };
  }, []);
  useEffect(() => {
    const chart = native.current;
    if (!chart) {
      return;
    }
    for (const plot of plots) {
      let line = lines.current.get(plot.id);
      if (!line) {
        line = chart.addLineSeries({
          color: plot.color,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        lines.current.set(plot.id, line);
      }
      setPlotData(line, plot.points);
      line.applyOptions({ color: plot.color, lineWidth: plot.lineWidth ?? 1 });
    }
    const unsubscribe = plots.some((plot) => plot.points.length)
      ? link.subscribe((range) =>
          chart.timeScale().setVisibleRange({
            from: range.from as UTCTimestamp,
            to: range.to as UTCTimestamp,
          }),
        )
      : () => {};

    return unsubscribe;
  }, [plots, link]);
  useEffect(() => {
    native.current?.applyOptions({
      layout: {
        background: {
          type: ColorType.Solid,
          color:
            background ?? style.background ?? (theme === 'dark' ? '#111114' : '#ffffff'),
        },
        textColor: theme === 'dark' ? '#96969f' : '#72727b',
      },
    });
  }, [theme, style.background, background]);

  return (
    <div className="oscillator-pane">
      <span className="oscillator-label">{label}</span>
      <div
        ref={container}
        className="h-full w-full"
        role="img"
        aria-label={label}
      />
    </div>
  );
}
