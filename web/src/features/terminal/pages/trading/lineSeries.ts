import {
  MismatchDirection,
  type CandlestickData,
  type DataChangedScope,
  type ISeriesApi,
  type Time,
  type WhitespaceData,
} from 'lightweight-charts';

// Keep OHLC as the source for indicators, drawings and trading overlays. The
// native line series follows every data path, including live ticks and replay.
export function mirrorCloseSeries(
  candles: ISeriesApi<'Candlestick'>,
  line: ISeriesApi<'Line'>,
): () => void {
  const toPoint = (bar: CandlestickData<Time> | WhitespaceData<Time>) =>
    'close' in bar ? { time: bar.time, value: bar.close } : { time: bar.time };
  const sync = (scope: DataChangedScope) => {
    if (scope === 'full') {
      line.setData(candles.data().map(toPoint));
    } else {
      // Read only the newest bar; data() copies the entire history on each tick.
      const last = candles.dataByIndex(
        Number.MAX_SAFE_INTEGER,
        MismatchDirection.NearestLeft,
      );
      if (last) {
        line.update(toPoint(last));
      }
    }
  };
  sync('full');
  candles.subscribeDataChanged(sync);

  return () => candles.unsubscribeDataChanged(sync);
}
