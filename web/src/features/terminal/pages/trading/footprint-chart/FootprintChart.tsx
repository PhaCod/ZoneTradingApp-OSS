import {
  hasOrderFlowSource,
  isExchangeOrderFlowSymbol,
} from '../../../../market-data/source.ts';
import type { IChartApi, ISeriesApi, LogicalRange, Time } from 'lightweight-charts';
import { memo, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ThemeScope } from '../../../../../shared/theme/theme-scope/ThemeScope.tsx';
import { useI18n } from '../../../../../shared/i18n/useI18n.ts';
import {
  footprintBackground,
  footprintSignColor,
  footprintTextColor,
} from '../../../lib/footprint/colors.ts';
import { footprintRenderMode } from '../../../lib/footprint/layout.ts';
import { liquidityRequestStep } from '../../../lib/footprint/liquidity.ts';
import type { FootprintProfile } from '../../../lib/footprint/model.ts';
import {
  FootprintPrimitive,
  type FootprintColors,
} from '../../../lib/footprint/primitive.ts';
import { parseFootprintSettings } from '../../../lib/footprint/settings.ts';
import {
  buildFootprintWindow,
  footprintWindowRange,
  placeFootprintWindow,
  type FootprintWindowBar,
} from '../../../lib/footprint/window.ts';
import {
  bindFootprintActions,
  publishFootprintStatus,
  publishLiquidityStatus,
  useFootprintRows,
} from '../footprintState.ts';
import { FootprintWindowPanel } from '../footprint-window-panel/FootprintWindowPanel.tsx';
import {
  footprintWindowMetrics,
  footprintWindowSize,
} from '../footprint-window-panel/size.ts';
import { useFootprintData, type FootprintBarRequest } from '../useFootprintData.ts';
import { useLiquidityHeatmap } from '../useLiquidityHeatmap.ts';

type Props = {
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<'Candlestick'> | null>;
  chartEpoch: number;
  symbol: string;
  seconds: number;
  tickSize: number;
  colors: FootprintColors;
  /** JSON chart preference; missing keys keep the footprint defaults. */
  settings?: string;
  scope: string;
  replay: boolean;
  cursor: number | null;
};
type Viewport = {
  scope: string;
  bars: FootprintBarRequest[];
  spacing: number;
  width: number;
  height: number;
  first: number;
  last: number;
  priceSpan: number;
  /** Live tail OHLC in window view, so the panel's candles follow ticks. */
  tail: string;
};
/** Crosshair point in pane pixels plus the pane's viewport offset, measured with
 * each coalesced update so layout shifts never misplace the portalled panel. */
type Hover = {
  index: number;
  price: number;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
  /** Price pane size (excluding scales) at the same moment. */
  areaWidth: number;
  areaHeight: number;
  /** Viewport size: the window may extend over neighbouring panes. */
  viewWidth: number;
  viewHeight: number;
};
const PANEL_GAP = 12;
const NO_PROFILES: FootprintProfile[] = [];

export const FootprintChart = memo(
  function FootprintChart(p: Props) {
    const { t } = useI18n();
    const [view, setView] = useState<Viewport>({
      scope: '',
      bars: [],
      spacing: 88,
      width: 1000,
      height: 600,
      first: 0,
      last: 0,
      priceSpan: 0,
      tail: '',
    });
    const [hover, setHover] = useState<Hover | null>(null);
    const [dismissed, setDismissed] = useState(-1);
    const layer = useRef<HTMLDivElement>(null);
    const dataScope = `${p.symbol}:${p.seconds}:${p.replay}`;
    const latest = useRef(p);
    latest.current = p;
    const primitive = useRef<FootprintPrimitive | null>(null);
    const rowTicks = useFootprintRows(p.scope);
    const settings = useMemo(() => parseFootprintSettings(p.settings), [p.settings]);
    const windowMode =
      footprintRenderMode(settings.mode, view.spacing, view.width) === 'window';
    const windowRef = useRef(windowMode);
    windowRef.current = windowMode;
    const fit = () => {
      const ts = p.chartRef.current?.timeScale();
      if (!ts) {
        return;
      }
      const spacing = ts.width() < 520 ? 44 : 88;
      const range = ts.getVisibleLogicalRange();
      ts.applyOptions({ barSpacing: spacing });
      if (range) {
        const count = p.seriesRef.current?.data().length ?? 0;
        const right = Math.min(range.to, Math.max(0, count - 1) + 2);
        ts.setVisibleLogicalRange({
          from: right - ts.width() / spacing,
          to: right,
        } as LogicalRange);
      }
    };
    useEffect(() => {
      const series = p.seriesRef.current;
      const chart = p.chartRef.current;
      if (!series || !chart) {
        return;
      }
      const ts = chart.timeScale();
      const oldSpacing = ts.options().barSpacing;
      const oldMinimum = ts.options().minBarSpacing;
      ts.applyOptions({ minBarSpacing: Math.max(6, ts.width() / 480) });
      const native = new FootprintPrimitive(p.tickSize, rowTicks, p.colors, settings);
      series.attachPrimitive(native);
      primitive.current = native;
      const element = chart.chartElement();
      // Crosshair moves (mouse hover or touch-and-hold) are coalesced per frame.
      let pending: Omit<
        Hover,
        'offsetX' | 'offsetY' | 'areaWidth' | 'areaHeight' | 'viewWidth' | 'viewHeight'
      > | null = null;
      let hoverFrame = 0;
      const flushHover = () => {
        hoverFrame = 0;
        const pane = element.getBoundingClientRect();
        const next = pending && {
          ...pending,
          offsetX: Math.round(pane.left),
          offsetY: Math.round(pane.top),
          areaWidth: ts.width(),
          areaHeight: chart.paneSize().height,
          viewWidth: document.documentElement.clientWidth || window.innerWidth,
          viewHeight: document.documentElement.clientHeight || window.innerHeight,
        };
        setHover((old) =>
          old === next ||
          (old &&
            next &&
            old.index === next.index &&
            old.price === next.price &&
            old.x === next.x &&
            old.y === next.y &&
            old.offsetX === next.offsetX &&
            old.offsetY === next.offsetY &&
            old.areaWidth === next.areaWidth &&
            old.areaHeight === next.areaHeight &&
            old.viewWidth === next.viewWidth &&
            old.viewHeight === next.viewHeight)
            ? old
            : next,
        );
      };
      const onCrosshair = (
        param: Parameters<Parameters<IChartApi['subscribeCrosshairMove']>[0]>[0],
      ) => {
        const price =
          param.point && typeof param.time === 'number'
            ? series.coordinateToPrice(param.point.y)
            : null;
        native.setHover(typeof param.time === 'number' ? param.time : null, price);
        pending =
          param.point && param.logical != null && price != null && Number.isFinite(price)
            ? {
                index: Math.round(param.logical),
                price,
                x: param.point.x,
                y: param.point.y,
              }
            : null;
        if (!pending) {
          cancelAnimationFrame(hoverFrame);
          flushHover();
        } else if (!hoverFrame) {
          hoverFrame = requestAnimationFrame(flushHover);
        }
      };
      chart.subscribeCrosshairMove(onCrosshair);
      const leave = () => {
        pending = null;
        cancelAnimationFrame(hoverFrame);
        flushHover();
      };
      element.addEventListener('pointerleave', leave);
      let frame = 0;
      let fitted = false;
      const read = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          const props = latest.current;
          const data = series.data();
          const width = ts.width();
          let range = ts.getVisibleLogicalRange();
          let spacing = ts.options().barSpacing;
          if (!range) {
            return;
          }
          const minimum = Math.max(6, width / 480);
          if (ts.options().minBarSpacing !== minimum) {
            ts.applyOptions({ minBarSpacing: minimum });
          }
          if (!fitted && data.length) {
            fitted = true;
            if (spacing < 68) {
              fit();
              range = ts.getVisibleLogicalRange();
              spacing = ts.options().barSpacing;
              if (!range) {
                return;
              }
            }
          }
          const window = footprintRenderMode(
            parseFootprintSettings(props.settings).mode,
            spacing,
            width,
          );
          const bars: FootprintBarRequest[] = [];
          const lastIndex = Math.min(data.length - 1, Math.ceil(range.to));
          const firstIndex = Math.max(0, Math.floor(range.from) - 1);
          // Window view loads only the hovered neighbourhood, not every bar.
          for (
            let i = lastIndex;
            window !== 'window' && i >= firstIndex && bars.length < 512;
            i--
          ) {
            const bar = data[i]!;
            if (typeof bar.time !== 'number' || !('open' in bar)) {
              continue;
            }
            const next = data[i + 1];
            const end = Math.min(
              bar.time + props.seconds,
              typeof next?.time === 'number' ? next.time : Infinity,
            );
            bars.push({
              time: bar.time,
              end,
              live: i === data.length - 1 && !props.replay,
            });
          }
          const firstTime = data[firstIndex]?.time;
          const lastTime = data[lastIndex]?.time;
          const paneHeight = chart.paneSize().height;
          const top = series.coordinateToPrice(0);
          const bottom = series.coordinateToPrice(paneHeight);
          const next: Viewport = {
            scope: `${props.symbol}:${props.seconds}:${props.replay}`,
            bars,
            spacing,
            width,
            height: paneHeight,
            first: typeof firstTime === 'number' ? firstTime : 0,
            last: typeof lastTime === 'number' ? lastTime : 0,
            priceSpan: top != null && bottom != null ? Math.abs(top - bottom) : 0,
            tail: '',
          };
          const tailBar = data.at(-1);
          if (window === 'window' && tailBar && 'close' in tailBar) {
            next.tail = `${String(tailBar.time)}:${tailBar.open}:${tailBar.high}:${tailBar.low}:${tailBar.close}`;
          }
          setView((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
        });
      };
      ts.subscribeVisibleLogicalRangeChange(read);
      series.subscribeDataChanged(read);
      const resize = new ResizeObserver(read);
      resize.observe(element);
      read();

      return () => {
        cancelAnimationFrame(frame);
        cancelAnimationFrame(hoverFrame);
        resize.disconnect();
        element.removeEventListener('pointerleave', leave);
        ts.unsubscribeVisibleLogicalRangeChange(read);
        series.unsubscribeDataChanged(read);
        primitive.current = null;
        chart.unsubscribeCrosshairMove(onCrosshair);
        setHover(null);
        try {
          series.detachPrimitive(native);
          ts.applyOptions({ minBarSpacing: oldMinimum, barSpacing: oldSpacing });
        } catch {
          /* chart was disposed */
        }
      };
    }, [p.chartEpoch, p.symbol, p.seconds, p.replay, p.chartRef, p.seriesRef]);
    // Window view: the hovered candle and up to N neighbours on each side,
    // limited to what fits beside the candle on the wider side of the viewport.
    const metrics = footprintWindowMetrics(settings.windowScale / 100);
    const hoverIndex = windowMode && hover ? hover.index : -1;
    const pointerX = hover ? hover.offsetX + hover.x : 0;
    const room = hover
      ? Math.max(pointerX, hover.viewWidth - pointerX) - view.spacing / 2 - PANEL_GAP - 8
      : 0;
    const fitting = Math.floor(((room - metrics.price) / metrics.column - 1) / 2);
    const neighbors = Math.max(0, Math.min(settings.windowNeighbors, fitting));
    const windowBars = useMemo((): FootprintWindowBar[] => {
      const series = p.seriesRef.current;
      if (hoverIndex < 0 || !series) {
        return [];
      }
      const data = series.data();
      const { from, to } = footprintWindowRange(hoverIndex, neighbors, data.length);
      const bars: FootprintWindowBar[] = [];
      for (let i = from; i <= to; i++) {
        const bar = data[i];
        if (bar && typeof bar.time === 'number' && 'open' in bar) {
          bars.push({
            time: bar.time,
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
          });
        }
      }

      return bars;
      // view.last, view.tail and chartEpoch change when bars are appended, the
      // live candle ticks or the chart is recreated: series.data() is re-read.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hoverIndex, neighbors, view.last, view.tail, p.seriesRef, p.chartEpoch]);
    const windowRequests = useMemo(
      () =>
        windowBars.map((bar, i) => ({
          time: bar.time,
          end: Math.min(bar.time + p.seconds, windowBars[i + 1]?.time ?? Infinity),
          live: !p.replay && bar.time === p.seriesRef.current?.data().at(-1)?.time,
        })),
      [windowBars, p.seconds, p.replay, p.seriesRef],
    );
    const bars = view.scope !== dataScope ? [] : windowMode ? windowRequests : view.bars;
    const queries = useFootprintData(p.symbol, bars, p.tickSize, p.replay, p.cursor);
    const signature = queries.map((q) => q.dataUpdatedAt).join(':');
    const profiles = useMemo(
      () => queries.flatMap((q) => (q.data ? [q.data] : [])),
      [signature, bars],
    );
    const styleSignature = JSON.stringify(p.colors);
    useEffect(() => {
      // Window-view profiles feed only the floating panel; the canvas then
      // draws normal OHLC candles.
      primitive.current?.setProfiles(
        windowMode ? NO_PROFILES : profiles,
        p.tickSize,
        rowTicks,
        p.colors,
        settings,
      );
    }, [
      profiles,
      p.tickSize,
      rowTicks,
      styleSignature,
      settings,
      p.chartEpoch,
      windowMode,
    ]);
    // Recorded order-book liquidity behind the candles (never estimated).
    const liquidityStep = liquidityRequestStep(p.tickSize, view.priceSpan);
    const liquidity = useLiquidityHeatmap({
      symbol: p.symbol,
      seconds: p.seconds,
      first: view.first,
      last: view.last,
      step: view.priceSpan > 0 ? liquidityStep : 0,
      enabled: settings.liquidity && view.scope === dataScope,
      replay: p.replay,
      cursor: p.cursor,
    });
    const grid = settings.liquidity ? (liquidity.data ?? null) : null;
    useEffect(() => {
      primitive.current?.setLiquidity(grid);
    }, [grid, p.chartEpoch]);
    const liquidityAvailable = grid?.available ?? null;
    const retentionDays = grid?.retentionDays ?? 7;
    useEffect(() => {
      publishLiquidityStatus(
        p.scope,
        settings.liquidity
          ? { symbol: p.symbol, available: liquidityAvailable, retentionDays }
          : null,
      );
    }, [p.scope, p.symbol, settings.liquidity, liquidityAvailable, retentionDays]);
    useEffect(() => () => publishLiquidityStatus(p.scope, null), [p.scope]);
    const sources = new Set(
      profiles.filter((profile) => profile.rows.length).map((profile) => profile.source),
    );
    const pending = queries.filter((q) => q.isFetching || q.isPending).length;
    const failed = queries.some((q) => q.isError);
    const empty =
      profiles.length > 0 && profiles.every((profile) => !profile.rows.length);
    const delta =
      footprintRenderMode(settings.mode, view.spacing, view.width) !== 'bid-ask';
    const description =
      sources.size > 1
        ? `${delta ? 'Delta · ' : ''}Mixed feeds · quote bars estimated`
        : sources.has('trades')
          ? `${delta ? 'Delta (buy − sell)' : 'Sell × Buy'} · trade volume`
          : sources.has('quote-ticks')
            ? `${delta ? 'Delta (up − down)' : 'Down × Up'} · quote tick estimate`
            : '';
    const orderFlow = hasOrderFlowSource(p.symbol);
    const status = !orderFlow
      ? 'This data source has no trade data for footprint'
      : failed
        ? 'Tick history unavailable'
        : pending && !windowMode
          ? `Loading ${profiles.length}/${bars.length}`
          : empty && !windowMode
            ? isExchangeOrderFlowSymbol(p.symbol)
              ? 'Recording exchange trades · history starts when recording began'
              : 'No tick history in view'
            : windowMode
              ? 'Hover candles for footprint'
              : !bars.length
                ? 'Zoom in to load price levels'
                : '';
    const actions = useRef({
      fit,
      retry: () => {
        for (const query of queries) {
          void query.refetch();
        }
      },
    });
    actions.current = {
      fit,
      retry: () => {
        for (const query of queries) {
          void query.refetch();
        }
      },
    };
    useEffect(
      () =>
        bindFootprintActions(
          p.scope,
          () => actions.current.fit(),
          () => actions.current.retry(),
        ),
      [p.scope],
    );
    const needsFit = view.spacing < 68 && !windowMode;
    const canRetry = orderFlow && (failed || empty);
    useEffect(() => {
      publishFootprintStatus(p.scope, { description, status, needsFit, canRetry });
    }, [p.scope, description, status, needsFit, canRetry]);
    // Escape hides the window until the pointer reaches another candle.
    const visible = windowMode && hover != null && windowBars.length > 0;
    useEffect(() => {
      if (!visible) {
        return;
      }
      const onKey = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          setDismissed(hoverIndex);
        }
      };
      document.addEventListener('keydown', onKey);

      return () => document.removeEventListener('keydown', onKey);
    }, [visible, hoverIndex]);
    useEffect(() => {
      // Reaching another candle (or leaving the chart) ends the dismissal.
      setDismissed((old) => (old >= 0 && old !== hoverIndex ? -1 : old));
    }, [hoverIndex]);
    const profileMap = useMemo(
      () => new Map<number, FootprintProfile>(profiles.map((item) => [item.time, item])),
      [profiles],
    );
    const rows = Math.max(
      7,
      Math.min(
        15,
        Math.floor(
          ((hover?.viewHeight ?? view.height) - metrics.header - 16) / metrics.row,
        ),
      ),
    );
    const hoveredBar = windowBars.findIndex(
      (bar) => bar.time === p.seriesRef.current?.data()[hoverIndex]?.time,
    );
    const model = useMemo(
      () =>
        visible && hover && hoveredBar >= 0
          ? buildFootprintWindow({
              bars: windowBars,
              hovered: hoveredBar,
              price: hover.price,
              profiles: profileMap,
              baseStep: p.tickSize * Math.max(1, rowTicks),
              rows,
              imbalanceRatio: settings.imbalanceRatio,
              zoom: settings.windowZoom / 100,
            })
          : null,
      [
        visible,
        windowBars,
        hoveredBar,
        hover,
        profileMap,
        p.tickSize,
        rowTicks,
        rows,
        settings.imbalanceRatio,
        settings.windowZoom,
      ],
    );
    if (!model || !hover || dismissed === hoverIndex) {
      return (
        <div
          ref={layer}
          className="footprint-window-layer"
          aria-hidden="true"
        />
      );
    }
    const size = footprintWindowSize(
      model.columns.length,
      model.prices.length,
      metrics.scale,
    );
    const place = placeFootprintWindow({
      x: hover.offsetX + hover.x,
      y: hover.offsetY + hover.y,
      candleHalfWidth: view.spacing / 2,
      width: size.width,
      height: size.height,
      areaWidth: hover.viewWidth,
      areaHeight: hover.viewHeight,
      gap: PANEL_GAP,
    });
    const chart = p.chartRef.current;
    const series = p.seriesRef.current;
    const formatter = chart?.options().localization?.timeFormatter;
    // Intraday panels show only the clock ("01:40"), in the chart's time zone.
    const formatTime = (time: number) => {
      const full = formatter
        ? formatter(time as Time)
        : new Date(time * 1000).toISOString().slice(0, 16).replace('T', ' ');
      const clock =
        p.seconds < 86400 ? /(\d{1,2}:\d{2}(?::\d{2})?)\s*$/.exec(full) : null;

      return clock ? clock[1]! : full;
    };
    // The panel sits on the chart surface; keep buy/sell numbers readable on it.
    const panelBackground = footprintBackground(p.colors.background, p.colors.dark);
    const formatPrice = (price: number) =>
      series ? series.priceFormatter().format(price) : String(price);

    return (
      <div
        ref={layer}
        className="footprint-window-layer"
      >
        {createPortal(
          <ThemeScope theme={p.colors.dark ? 'dark' : 'light'}>
            <div className="footprint-window-viewport">
              <FootprintWindowPanel
                model={model}
                left={place.left}
                top={place.top}
                title={t('studyFootprintWindow')}
                formatTime={formatTime}
                formatPrice={formatPrice}
                up={footprintTextColor(
                  footprintSignColor(p.colors.up, true),
                  panelBackground,
                )}
                down={footprintTextColor(
                  footprintSignColor(p.colors.down, false),
                  panelBackground,
                )}
                deltaBar={settings.deltaBar}
                highlights={settings.highlights}
                scale={metrics.scale}
              />
            </div>
          </ThemeScope>,
          document.body,
        )}
      </div>
    );
  },
  (a, b) =>
    a.chartRef === b.chartRef &&
    a.seriesRef === b.seriesRef &&
    a.chartEpoch === b.chartEpoch &&
    a.symbol === b.symbol &&
    a.seconds === b.seconds &&
    a.tickSize === b.tickSize &&
    a.scope === b.scope &&
    a.replay === b.replay &&
    a.settings === b.settings &&
    Math.floor((a.cursor ?? 0) / 1000) === Math.floor((b.cursor ?? 0) / 1000) &&
    JSON.stringify(a.colors) === JSON.stringify(b.colors),
);
