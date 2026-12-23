import { useEffect, useState } from 'react';
import type { Candle } from '../../../../shared/types/market.ts';
import type { NativeStudyProps } from './types.ts';

/** Price and volume streams can update independently; coalesce both into one frame. */
export function useStudyBars(p: NativeStudyProps): Candle[] {
  const [snapshot, setSnapshot] = useState<{
    symbol: string;
    seconds: number;
    bars: Candle[];
  }>({ symbol: '', seconds: 0, bars: [] });
  useEffect(() => {
    const price = p.seriesRef.current;
    const volume = p.volumeRef.current;
    let frame = 0;
    const refresh = () => {
      if (frame) {
        return;
      }
      frame = requestAnimationFrame(() => {
        frame = 0;
        const volumes = new Map(
          volume
            ?.data()
            .map((bar) => [Number(bar.time), 'value' in bar ? bar.value : 0]) ?? [],
        );
        const bars = (price?.data() ?? p.data).slice(-10000).flatMap((bar) =>
          'open' in bar && typeof bar.time === 'number'
            ? [
                {
                  time: bar.time,
                  open: bar.open,
                  high: bar.high,
                  low: bar.low,
                  close: bar.close,
                  volume: Math.max(0, volumes.get(bar.time) ?? 0),
                },
              ]
            : [],
        );
        setSnapshot({ symbol: p.symbol, seconds: p.seconds, bars });
      });
    };
    price?.subscribeDataChanged(refresh);
    volume?.subscribeDataChanged(refresh);
    refresh();

    return () => {
      cancelAnimationFrame(frame);
      price?.unsubscribeDataChanged(refresh);
      volume?.unsubscribeDataChanged(refresh);
    };
  }, [p.chartEpoch, p.symbol, p.seconds, p.seriesRef, p.volumeRef, p.data]);

  return snapshot.symbol === p.symbol && snapshot.seconds === p.seconds
    ? snapshot.bars
    : [];
}
