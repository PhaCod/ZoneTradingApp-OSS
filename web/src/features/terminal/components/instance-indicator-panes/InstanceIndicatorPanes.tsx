import type { CandlestickData, IChartApi, Time } from 'lightweight-charts';
import type { RefObject } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { OscillatorPane } from '../../../chart/components/oscillator-pane/OscillatorPane.tsx';
import { createTimeRangeLink } from '../../../chart/timeRangeLink.ts';
import { indicatorDefinition } from '../../../indicators/registry/index.ts';
import type { IndicatorInstance } from '../../../indicators/registry/types.ts';
import type { Candle } from '../../services/schemas.ts';
import './instance-indicator-panes.css';

export function InstanceIndicatorPanes({
  chartRef,
  chartEpoch,
  data,
  source,
  instances,
  isDark,
  background,
}: {
  chartRef: RefObject<IChartApi | null>;
  chartEpoch: number;
  data: CandlestickData<Time>[];
  source: Candle[];
  instances: IndicatorInstance[] | undefined;
  isDark: boolean;
  background: string;
}) {
  const [link] = useState(createTimeRangeLink);
  const panes = useMemo(() => {
    const volume = new Map(source.map((candle) => [Number(candle.time), candle.volume]));
    const candles = data.map((candle) => ({
      ...candle,
      time: Number(candle.time),
      volume: volume.get(Number(candle.time)) ?? 0,
    }));

    return (instances ?? []).flatMap((instance) => {
      const definition = indicatorDefinition(instance.definitionId);
      if (
        !definition ||
        instance.definitionId.startsWith('builtin.') ||
        !instance.enabled ||
        instance.version > definition.version ||
        definition.placement !== 'oscillator'
      ) {
        return [];
      }

      return [
        {
          id: instance.id,
          label: `${definition.name}${typeof instance.inputs.period === 'number' ? ` ${instance.inputs.period}` : ''}`,
          plots: definition.calculate(candles, instance.inputs, instance.style),
        },
      ];
    });
  }, [data, source, instances]);
  const count = panes.length;
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !count) {
      return;
    }
    const publish = () => {
      const range = chart.timeScale().getVisibleRange();
      if (range && typeof range.from === 'number' && typeof range.to === 'number') {
        link.publish({ from: range.from, to: range.to });
      }
    };
    chart.timeScale().subscribeVisibleTimeRangeChange(publish);
    publish();

    return () => chart.timeScale().unsubscribeVisibleTimeRangeChange(publish);
  }, [chartRef, chartEpoch, link, count]);
  if (!count) {
    return null;
  }

  return (
    <div
      className="terminal-indicator-panes"
      style={{ height: `min(${count * 120}px, 42%)` }}
    >
      {panes.map((pane) => (
        <OscillatorPane
          key={pane.id}
          label={pane.label}
          plots={pane.plots}
          theme={isDark ? 'dark' : 'light'}
          background={background}
          link={link}
        />
      ))}
    </div>
  );
}
