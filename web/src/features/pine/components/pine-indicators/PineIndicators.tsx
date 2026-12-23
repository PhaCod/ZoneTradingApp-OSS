import { useContext, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { CandlestickData, IChartApi, Time } from 'lightweight-charts';
import type { IndicatorInstance } from '../../../indicators/registry/types.ts';
import type { Candle } from '../../../../shared/types/market.ts';
import { notifications } from '../../../../shared/lib/notifications.ts';
import { SkeletonBlock } from '../../../../shared/ui/index.ts';
import { isPineIndicator, pineDocument } from '../../model/instances.ts';
import { PineRunner, type PineRun } from '../../runtime/runner.ts';
import { pineBars } from '../../runtime/bars.ts';
import type { PineDataLoader } from '../../runtime/datasets.ts';
import type { PineMeta, PineResult } from '../../runtime/types.ts';
import { PineRenderer } from '../../rendering/PineRenderer.ts';
import { PinePane } from '../pine-pane/PinePane.tsx';
import { builtinPineSource } from '../../sources/catalog.ts';
import { indicatorDefinition } from '../../../indicators/registry/index.ts';
import { TerminalIndicatorContext } from '../../../terminal/integration/IndicatorContext.tsx';
import { PineTables } from '../pine-tables/PineTables.tsx';
import {
  readPlacements,
  withPlacement,
  type PineTableObject,
  type PineTablePlacement,
} from '../pine-tables/model.ts';

interface Props {
  chartRef: RefObject<IChartApi | null>;
  chartEpoch: number;
  instances: readonly IndicatorInstance[];
  data: CandlestickData<Time>[];
  source: readonly Candle[];
  symbol: string;
  timezone?: string;
  seconds: number;
  mintick: number;
  priceOffset: number;
  priceDigits: number;
  background: string;
  dark: boolean;
  replay: boolean;
  cursor?: number | null;
  load: PineDataLoader;
}

export function PineIndicators(props: Props) {
  const instances = props.instances.filter(
    (instance) =>
      instance.enabled &&
      instance.version === 1 &&
      (isPineIndicator(instance) || instance.definitionId.startsWith('builtin.')),
  );

  return (
    <div className="pine-panes">
      {instances.map((instance) => (
        <PineIndicator
          key={`${instance.id}:${props.symbol}:${props.seconds}:${props.replay}`}
          {...props}
          instance={instance}
        />
      ))}
    </div>
  );
}

function PineIndicator({
  instance,
  chartRef,
  chartEpoch,
  data,
  source,
  symbol,
  timezone,
  seconds,
  mintick,
  priceOffset,
  priceDigits,
  background,
  dark,
  replay,
  cursor,
  load,
}: Props & { instance: IndicatorInstance }) {
  const native = instance.definitionId.startsWith('builtin.');
  const [nativeSource, setNativeSource] = useState('');
  const document = useMemo(
    () =>
      native
        ? {
            source: nativeSource,
            title: `${indicatorDefinition(instance.definitionId)?.name ?? instance.definitionId}${typeof instance.inputs.period === 'number' ? ` ${instance.inputs.period}` : ''}`,
            overlay:
              indicatorDefinition(instance.definitionId)?.placement !== 'oscillator',
          }
        : pineDocument(instance),
    [instance, native, nativeSource],
  );
  useEffect(() => {
    let active = true;
    if (native) {
      void builtinPineSource(instance).then((result) => {
        if (active && result) {
          setNativeSource(result.source);
        }
      });
    }

    return () => {
      active = false;
    };
  }, [instance, native]);
  const [completed, setCompleted] = useState<{ result: PineResult; run: PineRun } | null>(
    null,
  );
  const runner = useRef<PineRunner | null>(null);
  const renderer = useRef<PineRenderer | null>(null);
  const scope = `pine:${instance.id}:${symbol}:${seconds}`;
  useEffect(() => {
    const current = new PineRunner(load, (result, run) => setCompleted({ result, run }));
    runner.current = current;

    return () => {
      current.dispose();
      runner.current = null;
      notifications.dismissScope(scope);
    };
  }, [load, scope]);
  const bars = useMemo(() => {
    const volume = new Map(source.map((bar) => [bar.time, bar.volume]));

    return pineBars(
      data.map((bar) => ({
        ...bar,
        time: Number(bar.time),
        volume: volume.get(Number(bar.time)) ?? 0,
      })),
    );
  }, [data, source]);
  const meta = useMemo<PineMeta>(
    () => ({
      ticker: symbol,
      tickerid: symbol,
      tfSeconds: seconds,
      timezone: timezone || 'Etc/UTC',
      mintick,
      chartBg: background,
      chartFg: dark ? '#eeeeee' : '#18181b',
      ...(replay && cursor ? { now: cursor * 1000 } : {}),
    }),
    [symbol, timezone, seconds, mintick, background, dark, replay, cursor],
  );
  useEffect(() => {
    if (document.source) {
      runner.current?.submit({
        source: document.source,
        inputs: native ? {} : instance.inputs,
        bars,
        meta,
        replay,
        lastForming: !replay && (bars.t.at(-1) ?? 0) + seconds > Date.now() / 1000,
      });
    }
  }, [document.source, instance.inputs, bars, meta, replay, seconds, native]);
  useEffect(() => {
    if (!chartRef.current) {
      return;
    }
    const current = new PineRenderer(chartRef.current, true, document.overlay, seconds);
    renderer.current = current;

    return () => {
      current.dispose();
      renderer.current = null;
    };
  }, [chartRef, chartEpoch, document.overlay, seconds]);
  useEffect(() => {
    if (!completed) {
      return;
    }
    if (!completed.result.ok || !completed.result.outputs) {
      renderer.current?.clear();
      const error = completed.result.errors?.[0];
      notifications.error(
        document.title,
        `${error?.line ? `Line ${error.line}: ` : ''}${error?.message ?? 'Pine script failed.'}`,
        { scope },
      );

      return;
    }
    if (completed.result.warnings?.length) {
      notifications.warning(
        document.title,
        completed.result.warnings.map((warning) => warning.message).join('\n'),
        { scope },
      );
    } else {
      notifications.dismissScope(scope);
    }
    renderer.current?.update(
      completed.result.outputs,
      completed.run.bars,
      native ? {} : instance.style,
    );
    renderer.current?.setPriceDisplay(priceOffset, priceDigits);
  }, [
    completed,
    document.title,
    scope,
    instance.style,
    chartEpoch,
    native,
    priceOffset,
    priceDigits,
  ]);
  const chart = chartRef.current;
  const context = useContext(TerminalIndicatorContext);
  const placeTable = (key: string, placement: PineTablePlacement | null) => {
    const pane = context?.layout.panes.find((item) =>
      item.indicators.some((indicator) => indicator.id === instance.id),
    );
    if (pane && context) {
      context.onChange(
        pane.id,
        pane.indicators.map((indicator) =>
          indicator.id === instance.id
            ? {
                ...indicator,
                extensions: withPlacement(indicator.extensions, key, placement),
              }
            : indicator,
        ),
      );
    }
  };
  const tables =
    completed?.result.ok && completed.result.outputs
      ? (((completed.result.outputs.drawings as { tables?: unknown[] } | undefined)
          ?.tables ?? []) as PineTableObject[])
      : [];
  // Tables of an oscillator script belong to its own pane unless forced onto the chart.
  const chartTables = document.overlay ? tables : tables.filter((table) => table.fo);
  const paneTables = document.overlay ? [] : tables.filter((table) => !table.fo);
  const placements = readPlacements(instance.extensions);
  const plot = chart?.chartElement().closest<HTMLElement>('[data-chart-plot]') ?? null;
  const overlayTables = chartTables.length > 0 && chart && plot && (
    <PineTables
      tables={chartTables}
      placements={placements}
      onPlace={placeTable}
      title={document.title}
      host={plot}
      insets={{
        right: chart.priceScale('right').width(),
        bottom: chart.timeScale().height(),
      }}
    />
  );
  const status = (
    <span
      hidden
      data-pine-instance={instance.id}
      data-pine-status={!completed ? 'loading' : completed.result.ok ? 'ready' : 'error'}
    />
  );
  if (!document.overlay && !completed) {
    return (
      <section
        className="pine-pane"
        aria-label={document.title}
        aria-busy="true"
      >
        <SkeletonBlock height="100%" />
      </section>
    );
  }
  if (document.overlay || !chart || !completed?.result.outputs || !completed.result.ok) {
    return (
      <>
        {status}
        {overlayTables}
      </>
    );
  }

  return (
    <>
      {status}
      {overlayTables}
      <PinePane
        tables={paneTables}
        placements={placements}
        onPlaceTable={placeTable}
        main={chart}
        output={completed.result.outputs}
        bars={completed.run.bars}
        seconds={seconds}
        title={document.title}
        background={background}
        dark={dark}
      />
    </>
  );
}
