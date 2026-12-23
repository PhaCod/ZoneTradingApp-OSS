import { useQuery } from '@tanstack/react-query';
import { fetchOrderFlow } from '../../../market-data/marketRoutes.ts';
import { hasOrderFlowSource } from '../../../market-data/source.ts';
import { parseLiquidityGrid, type LiquidityGrid } from '../../lib/footprint/liquidity.ts';

export type LiquidityRequest = {
  symbol: string;
  seconds: number;
  /** First and last visible bar open times (unix seconds). */
  first: number;
  last: number;
  step: number;
  enabled: boolean;
  replay: boolean;
  cursor: number | null;
};

/** Recorded order-book depth for the visible bars. Ranges are quantized to
 * 256-bar chunks so panning reuses cached grids; the live chunk polls for the
 * current bucket. Replay asks only for depth recorded before its cursor. */
export function useLiquidityHeatmap(request: LiquidityRequest) {
  const { symbol, seconds, step, replay } = request;
  const chunk = Math.max(1, seconds) * 256;
  const from = Math.floor(request.first / chunk) * chunk;
  const to = (Math.floor(request.last / chunk) + 1) * chunk;
  const anchor = ((request.first % seconds) + seconds) % seconds;
  const until =
    replay && request.cursor != null ? Math.floor(request.cursor / 5000) * 5000 : null;
  const live = !replay && to * 1000 > Date.now();

  return useQuery<LiquidityGrid>({
    queryKey: ['footprint-liquidity', symbol, seconds, from, to, step, anchor, until],
    enabled:
      request.enabled &&
      hasOrderFlowSource(symbol) &&
      step > 0 &&
      request.last >= request.first &&
      request.first > 0 &&
      (!replay || until != null),
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        from: String(from * 1000),
        to: String(to * 1000),
        timeframe: String(Math.max(1, seconds)),
        step: String(step),
        anchor: String(anchor),
      });
      if (until != null) {
        params.set('until', String(until));
      }
      const response = await fetchOrderFlow(
        `liquidity/${encodeURIComponent(symbol)}?${params}`,
        symbol,
        { signal },
      );
      if (!response.ok) {
        throw new Error(`Liquidity history unavailable (${response.status})`);
      }

      return parseLiquidityGrid(await response.json(), anchor);
    },
    // Keep the previous grid while panning within the same symbol and timeframe.
    placeholderData: (previous, query) =>
      query?.queryKey[1] === symbol && query.queryKey[2] === seconds
        ? previous
        : undefined,
    staleTime: live ? 2000 : 60_000,
    gcTime: 120_000,
    retry: 1,
    refetchInterval: live ? 3000 : false,
    refetchOnWindowFocus: false,
  });
}
