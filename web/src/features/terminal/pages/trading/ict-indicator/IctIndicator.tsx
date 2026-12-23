import { ictModuleScene, type IctModule } from '../../../lib/ict/modules.ts';
import type { IctSettings } from '../../../lib/ict/settings.ts';
import type {
  CandlestickData,
  DataChangedHandler,
  IChartApi,
  ISeriesApi,
  Time,
} from 'lightweight-charts';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useIctSettings } from '../../../hooks/useIctSettings.ts';
import { ictBias, type IctContext } from '../../../lib/ict/engine.ts';
import { IctPrimitive } from '../../../lib/ict/primitive.ts';
import { completedIctBars, minuteOpensAtCursor } from '../../../lib/ict/security.ts';
import type { IctVolumeRange } from '../../../lib/ict/volumeRanges.ts';
import { cn } from '../../../lib/utils.ts';
import type { Symbol } from '../../../services/schemas.ts';
import { useTradingStore } from '../../../services/store/store.tsx';
import { TF_INTERVAL_MS, type Timeframe } from '../constants.ts';
import { sessionBreakSchedule } from '../sessionBreakSchedule.ts';
import { ICT_MTF, useIctSecurity } from '../useIctSecurity.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
import { visibleOnTimeframe } from '../../../../indicators/visibility.ts';

export function IctIndicator({
  chartRef,
  seriesRef,
  volumeRef,
  chartEpoch,
  scope,
  symbol,
  symbolInfo,
  timeframe,
  data,
  replayCursor,
  replay,
  settingsOverride,
  module,
}: {
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<'Candlestick'> | null>;
  volumeRef: RefObject<ISeriesApi<'Histogram'> | null>;
  chartEpoch: number;
  scope: string;
  symbol: string;
  symbolInfo?: Symbol;
  timeframe: Timeframe;
  data: CandlestickData<Time>[];
  replayCursor?: number | null;
  replay: boolean;
  settingsOverride?: IctSettings;
  module?: IctModule;
}) {
  const legacy = useIctSettings(scope);
  const settings = settingsOverride ?? legacy.settings;
  const symbols = useTradingStore((s) => s.symbols);
  const available = useMemo(() => symbols.map((s) => s.name), [symbols]);
  const seconds = TF_INTERVAL_MS[timeframe] / 1000;
  const cursor = replay && replayCursor != null ? replayCursor / 1000 : Date.now() / 1000;
  const draw = visibleOnTimeframe(settings, timeframe);
  const dataScope = `${symbol}:${timeframe}`;
  const [volumeRequest, setVolumeRequest] = useState<{
    scope: string;
    ranges: IctVolumeRange[];
  }>({ scope: '', ranges: [] });
  const security = useIctSecurity({
    enabled: draw,
    symbol,
    available,
    inputs: settings.inputs,
    seconds,
    from: Number(data[0]?.time ?? 0),
    latestTime: Number(data.at(-1)?.time ?? 0),
    cursor,
    replay,
    volumeRanges: volumeRequest.scope === dataScope ? volumeRequest.ranges : [],
  });
  const schedule = sessionBreakSchedule({
    symbol,
    category: symbolInfo?.category,
    timeZone: symbolInfo?.sessionTimezone,
    openTime: symbolInfo?.tradingHoursStart,
  });
  const context = useRef<IctContext>({
    seconds,
    tickSize: symbolInfo?.tickSize ?? 0.01,
    exchangeZone: symbolInfo?.sessionTimezone ?? 'UTC',
  });
  const getContext = useRef(() => context.current);
  getContext.current = () => ({
    ...context.current,
    minuteBars: minuteOpensAtCursor(security.minuteBars, cursor),
    vpBars:
      security.vpSeconds < seconds
        ? completedIctBars(security.vpBars, security.vpSeconds, cursor)
        : [],
    correlated: completedIctBars(security.correlated, seconds, cursor),
  });
  context.current = {
    seconds,
    tickSize: symbolInfo?.tickSize ?? 0.01,
    exchangeZone: symbolInfo?.sessionTimezone ?? 'UTC',
    sessionZone:
      schedule.sessionStart === 'ny-0930' || schedule.sessionStart === 'ny-1700'
        ? 'America/New_York'
        : (schedule.timeZone ?? 'UTC'),
    sessionOpen:
      schedule.sessionStart === 'ny-0930'
        ? 570
        : schedule.sessionStart === 'ny-1700'
          ? 1020
          : (schedule.openMinutes ?? 0),
  };
  const primitive = useRef<IctPrimitive | null>(null);
  const inputSignature = JSON.stringify(settings.inputs);
  useEffect(() => {
    const series = seriesRef.current;
    if (!draw || !chartRef.current || !series) {
      return;
    }
    const p = new IctPrimitive(
      settings.inputs,
      () => getContext.current(),
      () =>
        new Map(
          volumeRef.current
            ?.data()
            .map((bar) => [Number(bar.time), 'value' in bar ? bar.value : 0]) ?? [],
        ),
      settings.appearance,
      (ranges) => setVolumeRequest({ scope: dataScope, ranges }),
      module ? (scene) => ictModuleScene(module, scene) : undefined,
    );
    series.attachPrimitive(p);
    primitive.current = p;
    const volume = volumeRef.current;
    const onVolume: DataChangedHandler = (scope) => p.refresh(scope === 'full');
    volume?.subscribeDataChanged(onVolume);

    return () => {
      primitive.current = null;
      try {
        volume?.unsubscribeDataChanged(onVolume);
        series.detachPrimitive(p);
      } catch {
        /* disposed chart */
      }
    };
  }, [chartEpoch, draw, symbol, timeframe, scope, chartRef, seriesRef, volumeRef]);
  useEffect(() => {
    primitive.current?.configure(settings.inputs);
  }, [
    inputSignature,
    security.minuteBars,
    security.vpBars,
    security.correlated,
    symbolInfo?.tickSize,
    symbolInfo?.sessionTimezone,
    symbolInfo?.tradingHoursStart,
  ]);
  useEffect(() => {
    primitive.current?.setAppearance(settings.appearance);
  }, [settings.appearance, chartEpoch, draw]);
  const mtf = ICT_MTF.map(({ tf, seconds }, i) => ({
    tf,
    ...ictBias(completedIctBars(security.mtf[i]!, seconds, cursor)),
  }));
  const position = String(settings.inputs.tbl_pos_str);

  return (
    <>
      {draw && security.smt.state !== 'disabled' && security.smt.state !== 'ready' && (
        <div
          role="status"
          aria-label="SMT data status"
          className="absolute bottom-12 left-2 z-20 flex max-w-[calc(100%-16px)] items-center gap-2 rounded border border-border bg-card/95 px-2 py-1 text-[10px] text-muted-foreground"
        >
          <span>{security.smt.message}</span>
          {['error', 'stale'].includes(security.smt.state) && (
            <ControlButton
              type="button"
              aria-label="Retry SMT data"
              onClick={() => {
                void security.retrySmt();
              }}
              className="shrink-0 rounded px-1 py-0.5 text-foreground hover:bg-secondary"
            >
              <TerminalText label={'Retry'} />
            </ControlButton>
          )}
        </div>
      )}
      {draw && settings.inputs.show_mtf_table && (
        <table
          aria-label="ICT multi timeframe status"
          style={{ width: 'auto' }}
          className={cn(
            'pointer-events-none absolute z-20 w-auto whitespace-nowrap border border-border bg-card/95 text-[10px]',
            position.includes('Top') ? 'top-20' : 'bottom-10',
            position.includes('Left') ? 'left-2' : 'right-20',
          )}
        >
          <thead>
            <tr>
              <th className="border-b border-border px-2 py-1 text-left font-medium">
                <TerminalText label={'Timeframe'} />
              </th>
              <th className="border-b border-border px-2 py-1 text-left font-medium">
                ICT Flow
              </th>
            </tr>
          </thead>
          <tbody>
            {mtf.map(({ tf, text, direction }) => (
              <tr key={tf}>
                <td className="px-2 py-1">{tf}</td>
                <td
                  className={cn(
                    'px-2 py-1',
                    direction > 0
                      ? 'text-buy'
                      : direction < 0
                        ? 'text-sell'
                        : 'text-muted-foreground',
                  )}
                >
                  {text}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
