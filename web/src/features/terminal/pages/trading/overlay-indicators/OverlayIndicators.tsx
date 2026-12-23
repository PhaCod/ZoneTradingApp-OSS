import { useQueries, useQuery } from '@tanstack/react-query';
import type { CandlestickData, IChartApi, ISeriesApi, Time } from 'lightweight-charts';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useOverlayIndicatorSettings } from '../../../hooks/useOverlayIndicatorSettings.ts';
import { isTouchDevice } from '../../../lib/device.ts';
import { type IctBar } from '../../../lib/ict/engine.ts';
import { completedIctBars } from '../../../lib/ict/security.ts';
import type { IndicatorType } from '../../../lib/indicators.ts';
import { DynamicProfileRuntime } from '../../../lib/overlay-indicators/dynamicProfile.ts';
import {
  buildHtfSet,
  htfScene,
  htfSlots,
} from '../../../lib/overlay-indicators/htfCandles.ts';
import {
  profileMetrics,
  profileScene,
} from '../../../lib/overlay-indicators/profileScene.ts';
import { ScenePrimitive, type Scene } from '../../../lib/overlay-indicators/scene.ts';
import { cn } from '../../../lib/utils.ts';
import './overlay-indicators.css';
import type { ChartType } from '../chartTypes.ts';
import { TF_INTERVAL_MS, type Timeframe } from '../constants.ts';
import { closedVolumeOptions, loadIctBars } from '../useIctSecurity.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
const EMPTY: IctBar[] = [];
const MAX_SCENE_BARS = 10000;
type Props = {
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<'Candlestick'> | null>;
  lineSeriesRef: RefObject<ISeriesApi<'Line'> | null>;
  volumeRef: RefObject<ISeriesApi<'Histogram'> | null>;
  chartType: ChartType;
  chartEpoch: number;
  scope: string;
  symbol: string;
  timeframe: Timeframe;
  data: CandlestickData<Time>[];
  replay: boolean;
  replayCursor?: number | null;
  dark: boolean;
  tickSize: number;
};
export function OverlayIndicators(props: Props & { active: IndicatorType[] }) {
  return (
    <>
      {props.active.includes('ICT_HTF') && <HtfCandlesIndicator {...props} />}{' '}
      {props.active.includes('DYNAMIC_PROFILE') && <DynamicProfileIndicator {...props} />}
    </>
  );
}

function getBars(p: Props): IctBar[] {
  const volumes = new Map(
    p.volumeRef.current
      ?.data()
      .map((b) => [Number(b.time), 'value' in b ? b.value : 0]) ?? [],
  );

  return (p.seriesRef.current?.data() ?? []).slice(-MAX_SCENE_BARS).flatMap((b) =>
    'open' in b && typeof b.time === 'number'
      ? [
          {
            time: b.time,
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
            volume: volumes.get(b.time) ?? 0,
          },
        ]
      : [],
  );
}

function useScene(
  p: Props,
  build: (bars: IctBar[], full: boolean) => Scene,
  signature: string,
) {
  const latest = useRef({ p, build });
  latest.current = { p, build };
  const primitive = useRef<ScenePrimitive | null>(null);
  useEffect(() => {
    const series = p.chartType === 'line' ? p.lineSeriesRef.current : p.seriesRef.current;
    if (!series || !p.chartRef.current) {
      return;
    }
    const native = new ScenePrimitive(
      () => getBars(latest.current.p),
      (bars, full) => latest.current.build(bars, full),
      () =>
        Math.max(
          0,
          (latest.current.p.seriesRef.current?.data().length ?? 0) - MAX_SCENE_BARS,
        ),
    );
    series.attachPrimitive(native);
    primitive.current = native;
    const volume = p.volumeRef.current;
    const refresh = () => native.refresh();
    volume?.subscribeDataChanged(refresh);

    return () => {
      primitive.current = null;
      try {
        volume?.unsubscribeDataChanged(refresh);
        series.detachPrimitive(native);
      } catch {
        /* disposed chart */
      }
    };
  }, [
    p.chartEpoch,
    p.scope,
    p.symbol,
    p.timeframe,
    p.chartType,
    p.chartRef,
    p.seriesRef,
    p.lineSeriesRef,
    p.volumeRef,
  ]);
  useEffect(() => {
    primitive.current?.refresh();
  }, [signature, p.data, p.replayCursor]);
}

function historyOptions(
  p: Props,
  seconds: number,
  from: number,
  to: number,
  enabled = true,
) {
  const hour = Math.floor(to / 3600);

  return {
    queryKey: ['overlay-bars', p.symbol, seconds, Math.floor(from), hour],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      loadIctBars(p.symbol, seconds, from, Math.min(to, Date.now() / 1000), signal),
    enabled: enabled && p.data.length > 0,
    staleTime: p.replay ? 300000 : 20000,
    gcTime: isTouchDevice() ? 30_000 : 600_000,
    retry: 1,
    refetchInterval: p.replay ? (false as const) : 30000,
  };
}

export function HtfCandlesIndicator(p: Props) {
  const { values } = useOverlayIndicatorSettings('ICT_HTF', p.scope);
  const seconds = TF_INTERVAL_MS[p.timeframe] / 1000;
  const cursor =
    p.replay && p.replayCursor != null ? p.replayCursor / 1000 : Date.now() / 1000;
  const slots = htfSlots(values, seconds);
  const end = Math.min(Date.now() / 1000, (Math.floor(cursor / 3600) + 1) * 3600);
  const specs = slots.map((slot) => {
    const monthly = /M$/.test(slot.tf);
    const custom = slot.seconds === 86400 && Boolean(values.cfg_use_custom_daily);
    const historySeconds = monthly ? 86400 : slot.seconds;
    const from =
      Math.floor(
        (cursor - Math.max(3 * 86400, slot.seconds * (slot.count + 3) * 3)) / 86400,
      ) * 86400;
    const lowerSeconds = custom
      ? 1800
      : slot.seconds >= 86400
        ? 3600
        : slot.seconds >= 14400
          ? 900
          : slot.seconds >= 3600
            ? 300
            : slot.seconds >= 900
              ? 60
              : slot.seconds >= 60
                ? 5
                : 1;

    return {
      slot,
      monthly,
      custom,
      historySeconds,
      from,
      lowerSeconds,
      lowerFrom: custom ? from : Math.floor((cursor - slot.seconds * 1.3) / 3600) * 3600,
    };
  });
  const queries = useQueries({
    queries: specs.flatMap((spec) => {
      const mainStart = Number(p.data[0]?.time ?? cursor);
      const range = {
        from: spec.custom
          ? spec.from
          : spec.lowerSeconds < 60
            ? Math.floor(cursor / spec.slot.seconds) * spec.slot.seconds
            : spec.lowerFrom,
        to: spec.custom
          ? Math.floor(cursor / spec.lowerSeconds) * spec.lowerSeconds
          : Math.min(
              Math.ceil(mainStart / spec.lowerSeconds) * spec.lowerSeconds,
              Math.floor(cursor / spec.lowerSeconds) * spec.lowerSeconds,
            ),
      };
      const needs =
        p.data.length > 0 &&
        spec.slot.seconds >= 60 &&
        range.to > range.from &&
        (spec.custom || mainStart > cursor - spec.slot.seconds);

      // Second-based HTF candles aggregate the already loaded chart bars. Other
      // sets fetch only the missing prefix before those bars, never a rolling
      // all-day tick window or a polling request for an already closed range.
      return [
        historyOptions(
          p,
          spec.historySeconds,
          spec.from,
          end,
          !spec.custom && spec.slot.seconds >= 60,
        ),
        closedVolumeOptions(p.symbol, spec.lowerSeconds, range, needs),
      ];
    }),
  });
  const signature =
    JSON.stringify(values) + queries.map((q) => q.dataUpdatedAt).join(':');
  useScene(
    p,
    (bars) =>
      htfScene(
        specs.map((spec, i) =>
          buildHtfSet(
            spec.slot,
            queries[i * 2]?.data ?? EMPTY,
            completedIctBars(
              queries[i * 2 + 1]?.data ?? EMPTY,
              spec.lowerSeconds,
              cursor,
            ),
            bars,
            spec.lowerSeconds,
            seconds,
            cursor,
            values,
          ),
        ),
        bars,
        values,
        cursor,
      ),
    signature,
  );

  return null;
}
export function DynamicProfileIndicator(p: Props) {
  const text = useTerminalText();
  const { values } = useOverlayIndicatorSettings('DYNAMIC_PROFILE', p.scope);
  const seconds = TF_INTERVAL_MS[p.timeframe] / 1000;
  const cursor =
    p.replay && p.replayCursor != null ? p.replayCursor / 1000 : Date.now() / 1000;
  const target = Math.max(
    values.allowSeconds ? 1 : 60,
    Math.floor(seconds / Number(values.intragran)),
  );
  const lowerSeconds =
    [86400, 14400, 3600, 1800, 900, 300, 60, 30, 15, 5, 1].find((tf) => tf <= target) ??
    1;
  const signature = JSON.stringify(values) + p.symbol + p.timeframe + p.tickSize;
  const [volumeDemand, setVolumeDemand] = useState<{
    signature: string;
    from: number;
    to: number;
  } | null>(null);
  const request = volumeDemand?.signature === signature ? volumeDemand : null;
  const lower = useQuery(
    closedVolumeOptions(
      p.symbol,
      lowerSeconds,
      request,
      Boolean(values.useLowerTimeframe) &&
        lowerSeconds < seconds &&
        request != null &&
        request.to <= cursor,
    ),
  );
  const runtime = useRef<{
    signature: string;
    runtime: DynamicProfileRuntime;
    lower: IctBar[] | undefined;
  } | null>(null);
  const [metrics, setMetrics] = useState<[string, string][]>([]);
  useScene(
    p,
    (bars, full) => {
      if (!runtime.current || runtime.current.signature !== signature) {
        runtime.current = {
          signature,
          runtime: new DynamicProfileRuntime(values, p.tickSize),
          lower: lower.data,
        };
      }
      const current = runtime.current;
      const force = current.lower !== lower.data;
      current.lower = lower.data;
      current.runtime.update(
        bars,
        completedIctBars(lower.data ?? EMPTY, lowerSeconds, cursor),
        lowerSeconds,
        seconds,
        cursor,
        force || full,
      );
      const profile = current.runtime.profile;
      if (values.useLowerTimeframe && lowerSeconds < seconds && profile?.valid) {
        const from = bars[profile.left]?.time;
        const to = (bars[profile.updated]?.time ?? 0) + seconds;
        if (from != null && to <= cursor) {
          setVolumeDemand((old) =>
            old?.signature === signature && old.from === from && old.to === to
              ? old
              : { signature, from, to },
          );
        }
      }
      const next = profileMetrics(current.runtime, bars, values);
      setMetrics((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));

      return profileScene(current.runtime, bars, values, p.dark);
    },
    signature + lower.dataUpdatedAt + p.dark,
  );
  const position = String(values.tablePosition);
  if (!values.showMetrics) {
    return null;
  }

  return (
    <div
      aria-label={text('Dynamic Profile metrics')}
      className={cn(
        'overlay-profile-metrics pointer-events-none absolute z-20 max-w-[70%] overflow-hidden',
        position.includes('Bottom')
          ? 'bottom-12'
          : position.includes('Middle')
            ? 'top-1/2 -translate-y-1/2'
            : 'top-12',
        position.includes('Left')
          ? 'left-2'
          : position.includes('Center')
            ? 'left-1/2 -translate-x-1/2'
            : 'right-20',
      )}
      style={{ fontSize: Number(values.tableSizeInput) }}
    >
      <div className="overlay-profile-metrics__header">Dynamic Profile</div>
      <table className="overlay-profile-metrics__table">
        <tbody>
          {metrics.map(([label, value]) => (
            <tr
              key={label}
              className="overlay-profile-metrics__row"
            >
              <td className="overlay-profile-metrics__label">{text(label)}</td>
              <td className="overlay-profile-metrics__value">{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
