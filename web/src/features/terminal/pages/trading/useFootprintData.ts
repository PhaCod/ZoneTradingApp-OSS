import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { fetchLegacyMarket, fetchOrderFlow } from '../../../market-data/marketRoutes.ts';
import { hasOrderFlowSource } from '../../../market-data/source.ts';
import { isTouchDevice } from '../../lib/device.ts';
import { pruneFootprintCache } from '../../lib/footprint/cache.ts';
import {
  mergeFootprintBlocks,
  parseFootprintBlock,
  quoteTickFootprint,
  type FootprintBlock,
} from '../../lib/footprint/model.ts';
import { createHistoryQueue } from '../../lib/ict/historyQueue.ts';
import type { ReplayTick } from '../../services/replay.ts';

const runFootprintHistory = createHistoryQueue(2);
let legacyUntil = 0;

export const MAX_FOOTPRINT_FALLBACK_CHUNKS = 12;

export function buildFootprintFallbackRanges(
  from: number,
  to: number,
  chunkMs = 59000,
  maxChunks = MAX_FOOTPRINT_FALLBACK_CHUNKS,
): Array<[number, number]> {
  if (to <= from || chunkMs <= 0 || maxChunks <= 0) {
    return [];
  }
  const effectiveStart = Math.max(from, to - chunkMs * maxChunks);
  const ranges: Array<[number, number]> = [];
  for (let at = effectiveStart; at < to && ranges.length < maxChunks; at += chunkMs) {
    ranges.push([at, Math.min(at + chunkMs, to)]);
  }

  return ranges;
}
/** `live` marks the series' last candle: it is refreshed by position, not by
 * comparing its close with this device's clock, which may drift from the server. */
export type FootprintBarRequest = { time: number; end: number; live?: boolean };
export function useFootprintData(
  symbol: string,
  bars: FootprintBarRequest[],
  tickSize: number,
  replay: boolean,
  cursor: number | null,
) {
  const client = useQueryClient();
  const queries = useQueries({
    queries: bars.map((bar) => {
      const start = bar.time * 1000;
      const barEnd = bar.end * 1000;
      // The current replay second is intentionally excluded. A later tick at
      // the cursor's millisecond must not leak into an earlier replay position.
      const stop = replay
        ? Math.min(barEnd, Math.floor((cursor ?? 0) / 1000) * 1000)
        : barEnd;
      const live = !replay && (bar.live === true || barEnd > Date.now());

      return {
        queryKey: [
          'footprint-bar',
          symbol,
          start,
          barEnd,
          tickSize,
          replay ? stop : live ? 'live' : 'closed',
        ],
        enabled:
          stop > start && (!replay || cursor != null) && hasOrderFlowSource(symbol),
        // useQueries property tracking propagates each access to every observer.
        // With hundreds of visible candles, repeated data/status reads become
        // quadratic. These independent observers already notify on real updates.
        notifyOnChangeProps: 'all' as const,
        queryFn: ({ signal }: { signal: AbortSignal }) => {
          const load = async () => {
            // Core clamps a live range to its own clock; never trust ours here.
            const finish = live ? stop : Math.min(stop, Date.now());
            const blocks: FootprintBlock[] = [];
            for (let from = start; from < finish; from += 3600000) {
              if (signal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
              }
              const to = Math.min(from + 3600000, finish);
              // The live candle's last hour keeps receiving ticks.
              const tail = live && to >= finish;
              const block = await client.fetchQuery<FootprintBlock>({
                queryKey: ['footprint-block', symbol, from, to, tickSize],
                staleTime: (query) =>
                  tail ? 0 : query.state.data?.rows.length ? Infinity : 2000,
                gcTime: isTouchDevice() ? 30_000 : 300_000,
                queryFn: async ({ signal: chunkSignal }) => {
                  if (Date.now() >= legacyUntil) {
                    const params = new URLSearchParams({
                      from: String(from),
                      to: String(to),
                      step: String(tickSize),
                    });
                    const response = await fetchOrderFlow(
                      `footprint/${encodeURIComponent(symbol)}?${params}`,
                      symbol,
                      { signal: chunkSignal },
                    );
                    if (response.ok) {
                      return parseFootprintBlock(await response.json());
                    }
                    const error = await response.json().catch(() => null);
                    if (response.status !== 404 || error?.detail !== 'Not Found') {
                      throw new Error(
                        error?.detail ??
                          `Footprint history unavailable (${response.status})`,
                      );
                    }
                    legacyUntil = Date.now() + 30000;
                  }
                  // Older running bridges expose quote ticks but not trade flags.
                  // Keep Footprint usable, explicitly as an estimate, until restart.
                  const parts: FootprintBlock[] = [];
                  for (const [at, end] of buildFootprintFallbackRanges(from, to)) {
                    if (signal.aborted) {
                      throw new DOMException('Aborted', 'AbortError');
                    }
                    const part = await client.fetchQuery<FootprintBlock>({
                      queryKey: ['footprint-quote-block', symbol, at, end, tickSize],
                      staleTime: Infinity,
                      gcTime: isTouchDevice() ? 30_000 : 300_000,
                      retry: 1,
                      queryFn: async ({ signal: quoteSignal }) => {
                        const params = new URLSearchParams({
                          from: String(Math.max(0, at - 1000)),
                          to: String(end),
                          priority: 'background',
                        });
                        const response = await fetchLegacyMarket(
                          `replay-ticks/${encodeURIComponent(symbol)}?${params}`,
                          { signal: quoteSignal },
                        );
                        if (!response.ok) {
                          throw new Error(
                            `Footprint quote history unavailable (${response.status})`,
                          );
                        }
                        const raw = (await response.json()) as { ticks: ReplayTick[] };
                        if (!Array.isArray(raw.ticks)) {
                          throw new Error('Invalid footprint quote history');
                        }

                        return quoteTickFootprint(raw.ticks, tickSize, at, end);
                      },
                    });
                    parts.push(part);
                  }

                  return mergeFootprintBlocks(from / 1000, parts);
                },
                retry: 1,
              });
              if (signal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
              }
              blocks.push(block);
            }

            return mergeFootprintBlocks(bar.time, blocks);
          };

          // The live candle skips the history queue so it never waits behind
          // hundreds of closed candles loading on slower (tablet) connections.
          return live ? load() : runFootprintHistory(load, signal);
        },
        staleTime: live ? 1000 : Infinity,
        gcTime: isTouchDevice() ? 30_000 : 300_000,
        retry: 1,
        refetchInterval: live ? 2000 : (false as const),
        refetchOnWindowFocus: false,
      };
    }),
  });
  const updates = queries.map((query) => query.dataUpdatedAt).join(':');
  useEffect(() => {
    const timer = setTimeout(() => pruneFootprintCache(client), 500);

    return () => clearTimeout(timer);
  }, [client, updates]);

  return queries;
}
