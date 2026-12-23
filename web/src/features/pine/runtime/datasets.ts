import { TIMEFRAMES } from '../../../shared/types/market.ts';
import { TIMEFRAME_MS } from '../../chart/timeframes.ts';
import type { Candle } from '../../../shared/types/market.ts';
import type { PineBars, PineDataset, PineNeed } from './types.ts';
import { pineBars } from './bars.ts';

export type PineDataLoader = (
  symbol: string,
  timeframe: string,
  limit: number,
  range: { fromMs: number; toMs: number },
  options: { signal: AbortSignal },
) => Promise<Candle[]>;

/** Use only the application's broker adapter. Pine cannot choose an arbitrary URL. */
export async function loadPineDataset(
  need: PineNeed,
  bars: PineBars,
  load: PineDataLoader,
  signal: AbortSignal,
  replay: boolean,
): Promise<PineDataset | null> {
  const timeframe =
    need.kind === 'month'
      ? '1d'
      : (TIMEFRAMES.find((value) => TIMEFRAME_MS[value] / 1000 === need.sec) ??
        [...TIMEFRAMES]
          .reverse()
          .find(
            (value) =>
              TIMEFRAME_MS[value] / 1000 <= need.sec &&
              need.sec % (TIMEFRAME_MS[value] / 1000) === 0,
          ));
  if (
    !timeframe ||
    !Number.isFinite(need.sec) ||
    need.sec < 1 ||
    !bars.t.length ||
    need.symbol.includes('://') ||
    !/^[\w.:!/@# -]{1,80}$/.test(need.symbol)
  ) {
    return null;
  }
  const first = bars.t[0]!;
  const last = bars.t.at(-1)!;
  const span = Math.max(need.sec * 400, last - first);
  const data = await load(
    need.symbol,
    timeframe,
    10_000,
    {
      fromMs: Math.max(0, first - span) * 1000,
      toMs: (last + (replay ? 0 : need.sec)) * 1000,
    },
    { signal },
  );
  const sourceSeconds = TIMEFRAME_MS[timeframe] / 1000;
  const bounded = replay ? data.filter((bar) => bar.time + sourceSeconds <= last) : data;

  return { ...pineBars(bounded), srcSec: sourceSeconds };
}
