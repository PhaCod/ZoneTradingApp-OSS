import { useQuery } from '@tanstack/react-query';
import type { CandlestickData, IChartApi, ISeriesApi, Time } from 'lightweight-charts';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useOverlayIndicatorSettings } from '../../../hooks/useOverlayIndicatorSettings.ts';
import { playAlertBeep } from '../../../lib/chart-plugins/drawing-tools/line-alerts.ts';
import { formatChartPrice } from '../../../lib/chart-plugins/priceDisplay.ts';
import type { IctBar } from '../../../lib/ict/engine.ts';
import { completedIctBars } from '../../../lib/ict/security.ts';
import { ScenePrimitive } from '../../../lib/overlay-indicators/scene.ts';
import { FusionRuntime } from '../../../lib/smc-fusion/engine.ts';
import {
  FusionPositionsPrimitive,
  fusionPresentation,
} from '../../../lib/smc-fusion/presentation.ts';
import { useAuthStore } from '../../../services/store/store.tsx';
import { toast } from '../../../services/toast.ts';
import type { ChartType } from '../chartTypes.ts';
import { TF_INTERVAL_MS, type Timeframe } from '../constants.ts';
import { DRAWING_STYLES_EVENT, getStyleDefaults } from '../drawingStyles.ts';
import { loadIctBars } from '../useIctSecurity.ts';

type Props = {
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<'Candlestick'> | null>;
  lineSeriesRef: RefObject<ISeriesApi<'Line'> | null>;
  volumeRef: RefObject<ISeriesApi<'Histogram'> | null>;
  chartEpoch: number;
  scope: string;
  symbol: string;
  timeframe: Timeframe;
  chartType: ChartType;
  data: CandlestickData<Time>[];
  replay: boolean;
  replayCursor?: number | null;
  tickSize: number;
  accent: string;
  accountEquity: number;
  priceOffset: number;
};
const EMPTY: IctBar[] = [];

function monthlyBars(bars: IctBar[]) {
  const result: IctBar[] = [];
  for (const bar of bars) {
    const date = new Date(bar.time * 1000);
    const time = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000;
    const previous = result.at(-1);
    if (previous?.time === time) {
      previous.high = Math.max(previous.high, bar.high);
      previous.low = Math.min(previous.low, bar.low);
      previous.close = bar.close;
      previous.volume += bar.volume;
    } else {
      result.push({ ...bar, time });
    }
  }

  return result;
}

export function SmcFusionIndicator(p: Props) {
  const { values } = useOverlayIndicatorSettings('SMC_FUSION', p.scope);
  const owner = useAuthStore((state) => state.user?.id);
  const [style, setStyle] = useState(() => getStyleDefaults().position ?? {});
  useEffect(() => {
    const refresh = () => setStyle(getStyleDefaults().position ?? {});
    refresh();
    for (const event of [DRAWING_STYLES_EVENT, 'storage', 'chart-preferences-updated']) {
      window.addEventListener(event, refresh);
    }

    return () => {
      for (const event of [
        DRAWING_STYLES_EVENT,
        'storage',
        'chart-preferences-updated',
      ]) {
        window.removeEventListener(event, refresh);
      }
    };
  }, [owner]);
  const chartSeconds = TF_INTERVAL_MS[p.timeframe] / 1000;
  const monthly = values.sourceTF === '1M';
  const sourceSeconds =
    values.sourceTF === 'Current'
      ? chartSeconds
      : monthly
        ? 2592000
        : TF_INTERVAL_MS[values.sourceTF as Timeframe] / 1000;
  const sameTf = sourceSeconds === chartSeconds && !monthly;
  const cursor =
    p.replay && p.replayCursor != null ? p.replayCursor / 1000 : Date.now() / 1000;
  const until = Math.floor(cursor / sourceSeconds) * sourceSeconds + sourceSeconds;
  const from = until - Number(values.maxBars) * sourceSeconds * 1.5;
  const remote = useQuery({
    queryKey: [
      'smc-fusion-source',
      p.symbol,
      String(values.sourceTF),
      Number(values.maxBars),
      until,
    ],
    queryFn: async ({ signal }) => {
      const bars = await loadIctBars(
        p.symbol,
        monthly ? 86400 : sourceSeconds,
        from,
        Math.min(until, Date.now() / 1000),
        signal,
      );

      return monthly ? monthlyBars(bars) : bars;
    },
    enabled: !!values.enabled && !sameTf && p.data.length > 0,
    staleTime: p.replay ? Infinity : 20_000,
    gcTime: 300_000,
    retry: 1,
    refetchOnWindowFocus: false,
    refetchInterval: p.replay
      ? false
      : Math.max(1000, Math.min(30_000, sourceSeconds * 1000)),
  });
  const latest = useRef({
    p,
    values,
    style,
    source: remote.data ?? EMPTY,
    cursor,
    sourceSeconds,
    sameTf,
    monthly,
  });
  latest.current = {
    p,
    values,
    style,
    source: remote.data ?? EMPTY,
    cursor,
    sourceSeconds,
    sameTf,
    monthly,
  };
  const primitive = useRef<ScenePrimitive | null>(null);
  const positionPrimitive = useRef<FusionPositionsPrimitive | null>(null);
  const runtime = useRef<{ signature: string; runtime: FusionRuntime } | undefined>(
    undefined,
  );
  const alerted = useRef<{ signature: string; time: number } | undefined>(undefined);
  const signature = JSON.stringify(values) + p.symbol + sourceSeconds + p.tickSize;
  const runtimeSignature = useRef(signature);
  runtimeSignature.current = signature;
  useEffect(() => {
    const series = p.chartType === 'line' ? p.lineSeriesRef.current : p.seriesRef.current;
    if (!series || !p.chartRef.current || !values.enabled) {
      return;
    }
    const positions = new FusionPositionsPrimitive();
    positions.setIntervalSec(chartSeconds);
    series.attachPrimitive(positions);
    positionPrimitive.current = positions;
    let pointer: { x: number; y: number } | undefined;
    let refreshHover = () => {};
    let presentation:
      | {
          engine: FusionRuntime['engine'];
          processed: number;
          geometry: string;
          style: typeof style;
          accent: string;
          offset: number;
          result: ReturnType<typeof fusionPresentation>;
        }
      | undefined;
    const source = (): IctBar[] => {
      const volume = new Map(
        latest.current.p.volumeRef.current
          ?.data()
          .map((bar) => [Number(bar.time), 'value' in bar ? bar.value : 0]) ?? [],
      );

      return (latest.current.p.seriesRef.current?.data() ?? []).flatMap((bar) =>
        'open' in bar && typeof bar.time === 'number'
          ? [
              {
                time: bar.time,
                open: bar.open,
                high: bar.high,
                low: bar.low,
                close: bar.close,
                volume: volume.get(bar.time) ?? 0,
              },
            ]
          : [],
      );
    };
    const scene = new ScenePrimitive(source, (bars, full) => {
      const current = latest.current;
      const { values, p: props } = current;
      const signature = runtimeSignature.current;
      if (!runtime.current || runtime.current.signature !== signature) {
        runtime.current = {
          signature,
          runtime: new FusionRuntime(
            values,
            current.sourceSeconds,
            Math.max(Number.EPSILON, props.tickSize),
          ),
        };
      }
      const sourceBars = current.sameTf ? bars : current.source;
      // In live mode the last native chart candle is still forming, even on a stale feed.
      const cutoff = props.replay
        ? current.cursor
        : current.sameTf
          ? (bars.at(-1)?.time ?? 0)
          : Date.now() / 1000;
      const closed = current.monthly
        ? sourceBars.filter((bar) => {
            const date = new Date(bar.time * 1000);

            return (
              Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / 1000 <= cutoff
            );
          })
        : completedIctBars(sourceBars, current.sourceSeconds, cutoff);
      const hadHistory = runtime.current.runtime.engine.bars.length > 0;
      const engine = runtime.current.runtime.update(closed, full);
      const geometry = `${bars.length}:${bars[0]?.time}:${bars.at(-1)?.time}`;
      if (
        !presentation ||
        presentation.engine !== engine ||
        presentation.processed !== engine.processed ||
        presentation.geometry !== geometry ||
        presentation.style !== current.style ||
        presentation.accent !== props.accent ||
        presentation.offset !== props.priceOffset
      ) {
        const result = fusionPresentation(
          engine,
          bars,
          chartSeconds,
          current.sourceSeconds,
          values,
          current.style,
          props.accent,
          (price) => formatChartPrice(series, price),
        );
        presentation = {
          engine,
          processed: engine.processed,
          geometry,
          style: current.style,
          accent: props.accent,
          offset: props.priceOffset,
          result,
        };
        positions.setProgress(result.progress);
        positions.setDrawings(result.drawings);
        refreshHover();
      }
      positions.setAccentColor(props.accent);
      positions.setAccountEquity(props.accountEquity);
      const signal = engine.zones.at(-1);
      const time = signal?.accepted ?? 0;
      const before = alerted.current;
      alerted.current = { signature, time };
      if (
        hadHistory &&
        !full &&
        before?.signature === signature &&
        time > before.time &&
        signal &&
        time + current.sourceSeconds >= cutoff &&
        !props.replay &&
        !document.hidden &&
        values.enableAlerts
      ) {
        toast.info(
          'SMC Fusion',
          `${props.symbol} · ${signal.buy ? 'BUY' : 'SELL'} · ${signal.count} confluences · ${signal.names}`,
        );
        if (values.alertSound) {
          playAlertBeep();
        }
      }

      return presentation.result.scene;
    });
    series.attachPrimitive(scene);
    primitive.current = scene;
    refreshHover = () => {
      const id = positions.hitTestBox(pointer);
      positions.setHovered(id);
      scene.setHoveredId(id);
    };
    const onCrosshair = (event: { point?: { x: number; y: number } }) => {
      pointer = event.point;
      refreshHover();
    };
    const chart = p.chartRef.current;
    chart.subscribeCrosshairMove(onCrosshair);
    chart.timeScale().subscribeVisibleLogicalRangeChange(refreshHover);
    const volume = p.volumeRef.current;
    const refresh = () => scene.refresh();
    volume?.subscribeDataChanged(refresh);

    return () => {
      primitive.current = null;
      positionPrimitive.current = null;
      try {
        chart.unsubscribeCrosshairMove(onCrosshair);
        chart.timeScale().unsubscribeVisibleLogicalRangeChange(refreshHover);
        volume?.unsubscribeDataChanged(refresh);
        series.detachPrimitive(scene);
        series.detachPrimitive(positions);
      } catch {
        /* chart disposed */
      }
    };
  }, [p.chartEpoch, p.scope, p.symbol, p.timeframe, p.chartType, !!values.enabled]);
  useEffect(() => {
    primitive.current?.refresh();
    positionPrimitive.current?.refreshPriceDisplay();
  }, [
    signature,
    style,
    remote.data,
    p.data,
    p.replayCursor,
    p.accent,
    p.accountEquity,
    p.priceOffset,
  ]);

  return null;
}
