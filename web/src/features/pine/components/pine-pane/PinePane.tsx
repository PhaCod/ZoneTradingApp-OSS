import { useEffect, useRef, useState } from 'react';
import { ColorType, createChart, type IChartApi, type Time } from 'lightweight-charts';
import { observeChartSize } from '../../../chart/adapters/observeChartSize.ts';
import { PineRenderer } from '../../rendering/PineRenderer.ts';
import type { PineBars, PineOutputs } from '../../runtime/types.ts';
import { PineTables } from '../pine-tables/PineTables.tsx';
import type { PineTableObject, PineTablePlacement } from '../pine-tables/model.ts';
import './pine-pane.css';

export function PinePane({
  main,
  output,
  bars,
  seconds,
  title,
  background,
  dark,
  tables = [],
  placements = {},
  onPlaceTable,
}: {
  tables?: readonly PineTableObject[];
  placements?: Record<string, PineTablePlacement>;
  onPlaceTable?: (key: string, placement: PineTablePlacement | null) => void;
  main: IChartApi;
  output: PineOutputs;
  bars: PineBars;
  seconds: number;
  title: string;
  background: string;
  dark: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [section, setSection] = useState<HTMLElement | null>(null);
  const native = useRef<{ chart: IChartApi; renderer: PineRenderer } | null>(null);
  useEffect(() => {
    if (!host.current) {
      return;
    }
    const chart = createChart(host.current, {
      width: host.current.clientWidth,
      height: host.current.clientHeight,
      handleScroll: false,
      handleScale: false,
      timeScale: { visible: false },
      rightPriceScale: { minimumWidth: 72 },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
      layout: { fontFamily: 'Inter Variable, sans-serif', fontSize: 10 },
    });
    const renderer = new PineRenderer(chart, false, false, seconds);
    native.current = { chart, renderer };
    const stop = observeChartSize(host.current, chart);
    const follow = () => {
      const range = main.timeScale().getVisibleRange();
      if (range) {
        chart.timeScale().setVisibleRange(range as { from: Time; to: Time });
      }
    };
    main.timeScale().subscribeVisibleTimeRangeChange(follow);

    return () => {
      main.timeScale().unsubscribeVisibleTimeRangeChange(follow);
      stop();
      renderer.dispose();
      chart.remove();
      native.current = null;
    };
  }, [main, seconds]);
  useEffect(() => {
    const current = native.current;
    if (!current) {
      return;
    }
    current.renderer.update(output, bars);
    current.chart.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: background },
        textColor: dark ? '#a1a1aa' : '#71717a',
      },
    });
    const range = main.timeScale().getVisibleRange();
    if (range) {
      current.chart.timeScale().setVisibleRange(range);
    }
  }, [output, bars, dark, background, main]);

  return (
    <section
      ref={setSection}
      className="pine-pane"
      aria-label={title}
    >
      <span className="oscillator-label pine-pane__label">{title}</span>
      <div
        ref={host}
        className="pine-pane__canvas"
        role="img"
        aria-label={title}
      />
      {tables.length > 0 && onPlaceTable && section && (
        <PineTables
          tables={tables}
          placements={placements}
          onPlace={onPlaceTable}
          title={title}
          host={section}
          insets={{ right: 72, bottom: 0 }}
        />
      )}
    </section>
  );
}
