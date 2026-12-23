import type { CandlestickData, IChartApi, ISeriesApi, Time } from 'lightweight-charts';
import type { RefObject } from 'react';
import { useEffect, useRef } from 'react';
import { indicatorDefinition } from '../../../indicators/registry/index.ts';
import type { IndicatorInstance } from '../../../indicators/registry/types.ts';
import { setChartPriceDisplay } from '../../lib/chart-plugins/priceDisplay.ts';
import type { Candle } from '../../services/schemas.ts';

export function useInstanceIndicators(
  chartRef: RefObject<IChartApi | null>,
  candlesRef: RefObject<ISeriesApi<'Candlestick'> | null>,
  data: CandlestickData<Time>[],
  instances: IndicatorInstance[] | undefined,
  offset: number,
  digits: number,
  source: Candle[],
) {
  const plots = useRef(
    new Map<
      string,
      {
        chart: IChartApi;
        series: ISeriesApi<'Line'>;
        data: Array<{ time: Time; value: number }>;
      }
    >(),
  );
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !candlesRef.current || !instances) {
      return;
    }
    const keep = new Set<string>();
    const volumes = new Map(source.map((bar) => [Number(bar.time), bar.volume]));
    const candles = data.map((bar) => ({
      ...bar,
      time: Number(bar.time),
      volume: volumes.get(Number(bar.time)) ?? 0,
    }));
    for (const instance of instances) {
      const definition = indicatorDefinition(instance.definitionId);
      if (
        !definition ||
        instance.definitionId.startsWith('builtin.') ||
        !instance.enabled ||
        instance.version > definition.version ||
        definition.placement !== 'overlay'
      ) {
        continue;
      }
      for (const plot of definition.calculate(candles, instance.inputs, instance.style)) {
        const id = `${instance.id}:${plot.id}`;
        keep.add(id);
        let record = plots.current.get(id);
        if (record?.chart !== chart) {
          record = undefined;
        }
        if (!record) {
          const series = chart.addLineSeries({
            priceScaleId: 'right',
            lastValueVisible: false,
            priceLineVisible: false,
          });
          record = { chart, series, data: [] };
          plots.current.set(id, record);
        }
        record.series.applyOptions({ color: plot.color, lineWidth: plot.lineWidth ?? 1 });
        setChartPriceDisplay(record.series, offset, digits, 10 ** -digits);
        const points = plot.points.map((point) => ({
          time: point.time as Time,
          value: point.value,
        }));
        const tailOnly =
          record.data.length > 0 &&
          points.length >= record.data.length &&
          points.length <= record.data.length + 1 &&
          record.data
            .slice(0, -1)
            .every(
              (point, index) =>
                point.time === points[index]?.time &&
                point.value === points[index]?.value,
            ) &&
          record.data.at(-1)?.time === points[record.data.length - 1]?.time;
        if (tailOnly) {
          for (const point of points.slice(Math.max(0, record.data.length - 1))) {
            record.series.update(point);
          }
        } else {
          record.series.setData(points);
        }
        record.data = points;
      }
    }
    for (const [id, record] of plots.current) {
      if (!keep.has(id)) {
        if (record.chart === chart) {
          chart.removeSeries(record.series);
        }
        plots.current.delete(id);
      }
    }
  }, [chartRef, candlesRef, data, instances, offset, digits, source]);
}
