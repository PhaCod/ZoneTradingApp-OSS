import type { ISeriesApi, UTCTimestamp } from 'lightweight-charts';
import type { IndicatorPoint } from '../../indicators/contracts.ts';

const previousPoints = new WeakMap<ISeriesApi<'Line'>, readonly IndicatorPoint[]>();

export function setPlotData(
  series: ISeriesApi<'Line'>,
  points: readonly IndicatorPoint[],
) {
  const previous = previousPoints.get(series) ?? [];
  const tailOnly =
    previous.length > 0 &&
    points.length >= previous.length &&
    points.length <= previous.length + 1 &&
    previous
      .slice(0, -1)
      .every(
        (point, index) =>
          point.time === points[index]?.time && point.value === points[index]?.value,
      ) &&
    previous.at(-1)!.time === points[previous.length - 1]?.time;
  if (tailOnly) {
    for (let index = previous.length - 1; index < points.length; index++) {
      const point = points[index]!;
      series.update({ ...point, time: point.time as UTCTimestamp });
    }
  } else {
    series.setData(
      points.map((point) => ({ ...point, time: point.time as UTCTimestamp })),
    );
  }
  previousPoints.set(series, points);
}
