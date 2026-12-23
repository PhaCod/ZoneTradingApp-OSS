import { useEffect, useId, useMemo, useRef } from 'react';
import type { CandlestickData, IChartApi, ISeriesApi, Time } from 'lightweight-charts';
import type { RefObject } from 'react';

import { notifications } from '../../../../shared/lib/notifications.ts';
import { useMt5IndicatorAccess } from '../../model/access.ts';
import { isMt5ChartSource } from '../../../market-data/source.ts';
import type { IndicatorInstance } from '../../../indicators/registry/types.ts';
import { PinePane } from '../../../pine/components/pine-pane/PinePane.tsx';
import { PineRenderer } from '../../../pine/rendering/PineRenderer.ts';
import type { PineBars } from '../../../pine/runtime/types.ts';
import { FusionPositionsPrimitive } from '../../../terminal/lib/smc-fusion/presentation.ts';
import type { DrawingLine } from '../../../terminal/pages/trading/constants.ts';
import { getStyleDefaults } from '../../../terminal/pages/trading/drawingStyles.ts';
import { useTerminalText } from '../../../terminal/i18n/useTerminalText.ts';
import {
  isMt5Indicator,
  mt5LibraryId,
  mt5Minutes,
  mt5Name,
  mt5ScreenPanels,
  mt5TextScale,
  mt5Values,
} from '../../model/instances.ts';
import { SCREEN_TYPES } from '../../model/objects.ts';
import { mt5Outputs } from '../../model/outputs.ts';
import { findTradePlans } from '../../model/tradePlans.ts';
import { Mt5ScreenObjects } from '../mt5-screen-objects/Mt5ScreenObjects.tsx';
import { useMt5Series, type Mt5Status } from './useMt5Series.ts';

type Props = {
  chartRef: RefObject<IChartApi | null>;
  chartEpoch: number;
  instances: readonly IndicatorInstance[];
  data: CandlestickData<Time>[];
  symbol: string;
  /** The chart timeframe label, for notices. */
  timeframe: string;
  seconds: number;
  mintick: number;
  background: string;
  dark: boolean;
  replay: boolean;
  cursor?: number | null;
};

/** Requests whole buckets of bars so scrolling history does not restart a run. */
// Doubling buckets: scrolling back re-subscribes (and recomputes in MT5) a few
// times instead of every 500 bars.
const barsBucket = (count: number) => {
  let bucket = 500;
  while (bucket < count && bucket < 5000) {
    bucket *= 2;
  }

  return Math.min(5000, bucket);
};

const STATUS_TEXT: Readonly<Record<string, string>> = {
  mt5_source_required: 'MT5 indicators need an MT5 data source for this chart.',
  data_source_denied: 'This account cannot read the MT5 terminal of this chart.',
  compile_failed: 'MetaEditor could not prepare the indicator bridge.',
  metaeditor_missing: 'MetaEditor was not found next to the MT5 terminal.',
  bridge_not_started: 'The MT5 terminal did not start the indicator bridge.',
  terminal_unavailable: 'The MT5 terminal is not connected.',
  terminal_busy: 'The MT5 terminal did not close for the restart.',
  unknown_indicator: 'This indicator is not in your MT5 library.',
  too_many: 'Too many MT5 indicators are running in this terminal.',
  load: 'MT5 could not load this indicator: it may need DLL imports, a newer MT5 build or a licence for another account.',
  mt5_indicators_denied: 'This account is not allowed to use MT5 indicators.',
};

export function Mt5Indicators(props: Props) {
  const allowed = useMt5IndicatorAccess();
  const instances = props.instances.filter(
    (instance) => instance.enabled && isMt5Indicator(instance),
  );
  // Other data sources never run or show imported MT5 indicators.
  const active = allowed && isMt5ChartSource(props.symbol);
  const supported = mt5Minutes(props.seconds) !== null;
  useTimeframeNotice(active && instances.length > 0 && !supported, props.timeframe);
  if (!active || !instances.length || !supported) {
    return null;
  }

  return (
    <>
      {instances.map((instance) => (
        <Mt5Indicator
          key={`${instance.id}:${props.symbol}:${props.seconds}`}
          {...props}
          instance={instance}
        />
      ))}
    </>
  );
}

/** One notice per chart while its timeframe has no MT5 period. */
function useTimeframeNotice(show: boolean, timeframe: string) {
  const text = useTerminalText();
  const scope = `mt5-timeframe:${useId()}`;
  useEffect(() => {
    if (!show) {
      notifications.dismissScope(scope);

      return;
    }
    notifications.warning(
      text('MT5 indicators'),
      text(
        'MT5 has no {timeframe} timeframe: MT5 indicators are paused on this chart.',
      ).replace('{timeframe}', timeframe),
      { scope },
    );
  }, [show, timeframe, scope, text]);
  useEffect(() => () => notifications.dismissScope(scope), [scope]);
}

function useStatusNotice(title: string, scope: string, status: Mt5Status) {
  const text = useTerminalText();
  useEffect(() => {
    if (status.kind === 'error') {
      const known = STATUS_TEXT[status.code.split(':')[0]!];
      notifications.error(
        title,
        text(known ?? status.message ?? `MT5 indicator failed (${status.code}).`),
        { scope },
      );
    } else if (status.kind === 'restart') {
      notifications.warning(
        title,
        text(
          'This MT5 terminal is used for trading. Restart it once to start the read-only indicator bridge?',
        ),
        { scope, action: { label: text('Restart terminal'), onPress: status.confirm } },
      );
    } else {
      notifications.dismissScope(scope);
    }
  }, [status, title, scope, text]);
  useEffect(() => () => notifications.dismissScope(scope), [scope]);
}

function Mt5Indicator({
  instance,
  chartRef,
  chartEpoch,
  data,
  symbol,
  seconds,
  mintick,
  background,
  dark,
  replay,
  cursor,
}: Props & { instance: IndicatorInstance }) {
  const title = mt5Name(instance);
  const values = useMemo(() => mt5Values(instance), [instance]);
  const textScale = mt5TextScale(instance);
  const { series, status } = useMt5Series({
    library: mt5LibraryId(instance),
    symbol,
    minutes: mt5Minutes(seconds),
    values,
    bars: barsBucket(data.length),
    enabled: true,
  });
  useStatusNotice(title, `mt5:${instance.id}`, status);
  const bars = useMemo<PineBars>(
    () => ({
      t: data.map((bar) => Number(bar.time)),
      o: data.map((bar) => bar.open),
      h: data.map((bar) => bar.high),
      l: data.map((bar) => bar.low),
      c: data.map((bar) => bar.close),
      v: data.map(() => 0),
    }),
    [data],
  );
  const digits = Math.max(0, Math.min(10, Math.round(-Math.log10(mintick || 0.01))));
  const limit = replay && cursor ? cursor : null;
  const objects = useMemo(
    () =>
      (series?.objects ?? []).filter(
        (object) =>
          limit === null || (object.p ?? []).every((point) => point[0] <= limit),
      ),
    [series, limit],
  );
  const plans = useMemo(() => findTradePlans(objects), [objects]);
  const render = useMemo(() => {
    if (!series) {
      return null;
    }

    return mt5Outputs(series, bars, {
      cursor: limit,
      digits,
      skip: new Set(plans.flatMap((plan) => plan.names)),
      textScale,
    });
  }, [series, bars, limit, digits, plans, textScale]);
  const renderer = useRef<PineRenderer | null>(null);
  const overlay = render?.overlay ?? true;
  useEffect(() => {
    if (!chartRef.current || !overlay) {
      return;
    }
    const current = new PineRenderer(chartRef.current, true, true, seconds);
    renderer.current = current;

    return () => {
      current.dispose();
      renderer.current = null;
    };
  }, [chartRef, chartEpoch, overlay, seconds]);
  useEffect(() => {
    // Child effects run before ChartPanel paints prepended history; touching the
    // time scale first would shift its saved view and jump the chart. Paint on
    // the next frame, after the candles.
    const frame = requestAnimationFrame(() => {
      if (render?.overlay) {
        renderer.current?.update(render.outputs, bars);
      } else {
        renderer.current?.clear();
      }
    });

    return () => cancelAnimationFrame(frame);
  }, [render, bars, chartEpoch]);
  usePlanPositions(chartRef, chartEpoch, bars, plans, mintick, seconds);
  const chart = chartRef.current;
  const host = chart?.chartElement().closest<HTMLElement>('[data-chart-plot]') ?? null;
  const screen = mt5ScreenPanels(instance)
    ? objects.filter((object) => object.w === 0 && SCREEN_TYPES.has(object.t))
    : [];
  const statusMarker = (
    <span
      hidden
      data-mt5-instance={instance.id}
      data-mt5-status={status.kind}
    />
  );

  return (
    <>
      {statusMarker}
      {chart && host && series && (
        <Mt5ScreenObjects
          host={host}
          objects={screen}
          comment={series.comment}
          title={title}
          textScale={textScale}
          insets={{
            right: chart.priceScale('right').width(),
            bottom: chart.timeScale().height(),
          }}
        />
      )}
      {chart && render && !render.overlay && (
        <PinePane
          tables={[]}
          placements={{}}
          onPlaceTable={() => undefined}
          main={chart}
          output={render.outputs}
          bars={bars}
          seconds={seconds}
          title={title}
          background={background}
          dark={dark}
        />
      )}
    </>
  );
}

/** Trade plans found in the indicator's objects, drawn by the Position (SL/TP) tool. */
function usePlanPositions(
  chartRef: RefObject<IChartApi | null>,
  chartEpoch: number,
  bars: PineBars,
  plans: ReturnType<typeof findTradePlans>,
  mintick: number,
  seconds: number,
) {
  const primitive = useRef<FusionPositionsPrimitive | null>(null);
  const anchor = useRef<ISeriesApi<'Line'> | null>(null);
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) {
      return;
    }
    // An invisible series on the price scale carries the price transform.
    const series = chart.addLineSeries({
      color: 'transparent',
      lineVisible: false,
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
      autoscaleInfoProvider: () => null,
    });
    const positions = new FusionPositionsPrimitive();
    positions.setIntervalSec(seconds);
    series.attachPrimitive(positions);
    primitive.current = positions;
    anchor.current = series;

    return () => {
      series.detachPrimitive(positions);
      chart.removeSeries(series);
      primitive.current = null;
      anchor.current = null;
    };
  }, [chartRef, chartEpoch, seconds]);
  useEffect(() => {
    // After the candles' own paint (see Mt5Indicator): never shift the time scale first.
    const frame = requestAnimationFrame(() =>
      anchor.current?.setData(
        bars.t.map((time, index) => ({ time: time as Time, value: bars.c[index]! })),
      ),
    );

    return () => cancelAnimationFrame(frame);
  }, [bars, chartEpoch]);
  useEffect(() => {
    const style = getStyleDefaults().position ?? {};
    const drawings: DrawingLine[] = plans.map((plan) => ({
      ...style,
      id: plan.id,
      type: 'position',
      color: style.color ?? '#787b86',
      price: plan.entry,
      stopPrice: plan.stop,
      targetPrice: plan.target,
      side: plan.side,
      time: plan.start,
      time2: Math.max(plan.end, plan.start + seconds),
      extendFromCurrent: false,
      tickSize: mintick,
    }));
    primitive.current?.setProgress(new Map());
    primitive.current?.setDrawings(drawings);
  }, [plans, mintick, seconds, chartEpoch]);
}
