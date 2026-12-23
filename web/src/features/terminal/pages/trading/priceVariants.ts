import type {
  BarData,
  CandlestickData,
  DataChangedScope,
  IChartApi,
  ISeriesApi,
  Time,
  WhitespaceData,
} from 'lightweight-charts';
import { MismatchDirection } from 'lightweight-charts';
import type { ChartType } from './chartTypes.ts';

type Ohlc = Pick<BarData<Time>, 'time' | 'open' | 'high' | 'low' | 'close'>;
type SourceBar = CandlestickData<Time> | WhitespaceData<Time>;

/** Candle colours applied to the Heikin Ashi series (same as regular candles). */
export interface VariantCandleStyle {
  up: string;
  down: string;
  borderUp: string;
  borderDown: string;
  wickUp: string;
  wickDown: string;
  wickVisible: boolean;
  borderVisible: boolean;
}

const hasPrices = (bar: SourceBar): bar is CandlestickData<Time> => 'close' in bar;

/**
 * One Heikin Ashi candle from its source bar and the previous Heikin Ashi candle:
 * close = OHLC average, open = midpoint of the previous HA body (first bar: of
 * its own open/close), high/low extend the real range to include the HA body.
 */
export function heikinAshiBar(bar: Ohlc, previous: Ohlc | null): Ohlc {
  const close = (bar.open + bar.high + bar.low + bar.close) / 4;
  const open = previous
    ? (previous.open + previous.close) / 2
    : (bar.open + bar.close) / 2;

  return {
    time: bar.time,
    open,
    high: Math.max(bar.high, open, close),
    low: Math.min(bar.low, open, close),
    close,
  };
}

/** Heikin Ashi candles for a whole series; whitespace bars stay whitespace. */
export function heikinAshiSeries(
  bars: readonly SourceBar[],
): (Ohlc | WhitespaceData<Time>)[] {
  let previous: Ohlc | null = null;

  return bars.map((bar) => {
    if (!hasPrices(bar)) {
      return { time: bar.time };
    }
    previous = heikinAshiBar(bar, previous);

    return previous;
  });
}

/** Alternate price views share the authoritative OHLC stream and viewport. */
export function createPriceVariants(
  chart: IChartApi,
  candles: ISeriesApi<'Candlestick'>,
) {
  const area = chart.addAreaSeries({
    visible: false,
    priceLineVisible: false,
    lastValueVisible: false,
  });
  const bars = chart.addBarSeries({
    visible: false,
    priceLineVisible: false,
    lastValueVisible: false,
  });
  const heikin = chart.addCandlestickSeries({
    visible: false,
    priceLineVisible: false,
    lastValueVisible: false,
  });
  // Heikin Ashi candles depend on every earlier bar: keep the computed series so
  // a live tick only recomputes the last candle.
  let smoothed: (Ohlc | WhitespaceData<Time>)[] = [];
  const lastPriced = (before: number): Ohlc | null => {
    for (let index = before - 1; index >= 0; index -= 1) {
      const bar = smoothed[index]!;
      if ('close' in bar) {
        return bar;
      }
    }

    return null;
  };
  const sync = (scope: DataChangedScope) => {
    if (scope === 'full') {
      const data = candles.data() as SourceBar[];
      bars.setData([...data]);
      area.setData(
        data.map((bar) =>
          hasPrices(bar) ? { time: bar.time, value: bar.close } : { time: bar.time },
        ),
      );
      smoothed = heikinAshiSeries(data);
      heikin.setData(smoothed);

      return;
    }
    const bar = candles.dataByIndex(
      Number.MAX_SAFE_INTEGER,
      MismatchDirection.NearestLeft,
    ) as SourceBar | null;
    if (!bar) {
      return;
    }
    bars.update(bar);
    area.update(
      hasPrices(bar) ? { time: bar.time, value: bar.close } : { time: bar.time },
    );
    const last = smoothed[smoothed.length - 1];
    const time = Number(bar.time);
    if (last && Number(last.time) > time) {
      // An older bar changed: rebuild rather than guess the chain.
      sync('full');

      return;
    }
    const index =
      last && Number(last.time) === time ? smoothed.length - 1 : smoothed.length;
    const next = hasPrices(bar)
      ? heikinAshiBar(bar, lastPriced(index))
      : { time: bar.time };
    smoothed[index] = next;
    heikin.update(next);
  };
  candles.subscribeDataChanged(sync);
  sync('full');

  return {
    area,
    bars,
    heikin,
    update(
      type: ChartType,
      up: string,
      down: string,
      line: string,
      candle?: VariantCandleStyle,
    ) {
      bars.applyOptions({ visible: type === 'bars', upColor: up, downColor: down });
      area.applyOptions({
        visible: type === 'area',
        lineColor: line,
        topColor: `${line}66`,
        bottomColor: `${line}00`,
      });
      heikin.applyOptions({
        visible: type === 'heikin-ashi',
        ...(candle
          ? {
              upColor: candle.up,
              downColor: candle.down,
              borderUpColor: candle.borderUp,
              borderDownColor: candle.borderDown,
              wickUpColor: candle.wickUp,
              wickDownColor: candle.wickDown,
              wickVisible: candle.wickVisible,
              borderVisible: candle.borderVisible,
            }
          : { upColor: up, downColor: down }),
      });
    },
    dispose: () => candles.unsubscribeDataChanged(sync),
  };
}
