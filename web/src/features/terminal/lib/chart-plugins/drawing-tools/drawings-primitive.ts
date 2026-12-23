import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type {
  DataChangedScope,
  Time,
  ISeriesPrimitiveAxisView,
  ISeriesPrimitivePaneRenderer,
  ISeriesPrimitivePaneView,
} from 'lightweight-charts';
import type { DrawingLine } from '../../../pages/trading/constants.ts';
import type { IntrabarSource } from './extra-tools/common.ts';
import {
  CHANNEL_OPTIONS,
  HORIZONTAL_OPTIONS,
  TRENDLINE_OPTIONS,
  VERTICAL_OPTIONS,
} from './extra-tools/settings/builtin.settings.ts';
import { PluginBase } from '../plugin-base.ts';
import { chartPriceOffset } from '../priceDisplay.ts';
import { fibDrawingPrice, fibLevelColor, getFibSettings } from './fibonacci.ts';
import { getPositionSettings } from './positionSettings.ts';
import { labelTextColor } from './labelContrast.ts';
import { renderEntry } from './renderers.ts';
import {
  makeResolveCtx,
  resolveEntry,
  timeToX,
  type ResolveCtx,
  type VolumeSource,
} from './resolve.ts';
import type { DrawCtxInfo, EntryState, PositionCandle, ResolvedEntry } from './types.ts';

class DrawingsPaneRenderer implements ISeriesPrimitivePaneRenderer {
  private readonly _entries: ResolvedEntry[];
  private readonly _info: DrawCtxInfo;

  constructor(entries: ResolvedEntry[], info: DrawCtxInfo) {
    this._entries = entries;
    this._info = info;
  }

  draw(target: CanvasRenderingTarget2D): void {
    target.useBitmapCoordinateSpace((scope) => {
      for (const e of this._entries) {
        renderEntry(scope, e, this._info);
      }
    });
  }
}

class DrawingsPaneView implements ISeriesPrimitivePaneView {
  private readonly _source: DrawingsPrimitive;
  private _entries: ResolvedEntry[] = [];

  constructor(source: DrawingsPrimitive) {
    this._source = source;
  }

  update(): void {
    this._entries = this._source.resolveEntries();
  }

  renderer(): ISeriesPrimitivePaneRenderer {
    return new DrawingsPaneRenderer(this._entries, this._source.drawInfo());
  }
}

class PriceAxisLabelView implements ISeriesPrimitiveAxisView {
  private readonly _source: DrawingsPrimitive;
  private readonly _price: number;
  private readonly _color: string;
  private _y: number | null = null;

  constructor(source: DrawingsPrimitive, price: number, color: string) {
    this._source = source;
    this._price = price;
    this._color = color;
  }

  update(): void {
    this._y = this._source.series.priceToCoordinate(this._price);
  }

  coordinate(): number {
    return this._y ?? -1;
  }

  visible(): boolean {
    return this._y !== null;
  }

  tickVisible(): boolean {
    return true;
  }

  text(): string {
    return this._source.series.priceFormatter().format(this._price);
  }

  textColor(): string {
    return labelTextColor(this._color);
  }

  backColor(): string {
    return this._color;
  }
}

/** Vertical line time label on the time axis ("Show time label"). */
class TimeAxisLabelView implements ISeriesPrimitiveAxisView {
  private readonly _source: DrawingsPrimitive;
  private readonly _time: number;
  private readonly _color: string;
  private _x: number | null = null;

  constructor(source: DrawingsPrimitive, time: number, color: string) {
    this._source = source;
    this._time = time;
    this._color = color;
  }

  update(): void {
    this._x = this._source.timeCoordinate(this._time);
  }

  coordinate(): number {
    return this._x ?? -1;
  }

  visible(): boolean {
    return this._x !== null;
  }

  tickVisible(): boolean {
    return true;
  }

  text(): string {
    return formatAxisTime(this._source, this._time);
  }

  textColor(): string {
    return labelTextColor(this._color);
  }

  backColor(): string {
    return this._color;
  }
}

const pad2 = (value: number) => String(value).padStart(2, '0');

function formatAxisTime(source: DrawingsPrimitive, time: number): string {
  const formatter = source.chart.options().localization?.timeFormatter;
  if (formatter) {
    try {
      return formatter(time as Time);
    } catch {
      /* fall through to the default format */
    }
  }
  const date = new Date(time * 1000);

  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(
    date.getUTCDate(),
  )} ${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}`;
}

// Horizontal lines label their price on the axis unless "Show price label" is
// off; other drawings show their anchor prices only while selected
// (TradingView behavior) or always with "Price labels".
function appendAxisViews(
  views: PriceAxisLabelView[],
  d: DrawingLine,
  selectedIds: ReadonlySet<string>,
  source: DrawingsPrimitive,
): void {
  if (d.type === 'horizontal') {
    if (HORIZONTAL_OPTIONS.read(d).showPriceLabel || selectedIds.has(d.id)) {
      views.push(new PriceAxisLabelView(source, d.price, d.color));
    }

    return;
  }
  if (
    (d.type === 'trendline' && !d.measure && TRENDLINE_OPTIONS.read(d).priceLabels) ||
    (d.type === 'channel' && CHANNEL_OPTIONS.read(d).priceLabels)
  ) {
    if (Number.isFinite(d.price)) {
      views.push(new PriceAxisLabelView(source, d.price, d.color));
    }
    if (d.price2 != null) {
      views.push(new PriceAxisLabelView(source, d.price2, d.color));
    }
    if (d.type === 'channel' && d.price3 != null) {
      views.push(new PriceAxisLabelView(source, d.price3, d.color));
      if (d.price2 != null) {
        views.push(
          new PriceAxisLabelView(source, d.price2 + d.price3 - d.price, d.color),
        );
      }
    }

    return;
  }
  if ((d.type === 'fibonacci' || d.type === 'fibextension') && d.price2 != null) {
    const settings = getFibSettings(d);
    if (
      settings.axisLabels === 'always' ||
      (settings.axisLabels === 'selected' && selectedIds.has(d.id))
    ) {
      for (const level of settings.levels.filter((l) => l.enabled)) {
        const price = fibDrawingPrice(
          d,
          level.value,
          settings,
          chartPriceOffset(source.series),
        );
        if (price !== null) {
          views.push(
            new PriceAxisLabelView(source, price, fibLevelColor(d, settings, level)),
          );
        }
      }

      return;
    }
  }
  if (d.type === 'position') {
    const settings = getPositionSettings(d);
    if (
      settings.axisLabels === 'always' ||
      (settings.axisLabels === 'selected' && selectedIds.has(d.id))
    ) {
      views.push(new PriceAxisLabelView(source, d.price, d.color));
      if (d.targetPrice != null) {
        views.push(
          new PriceAxisLabelView(source, d.targetPrice, settings.targetLine.color),
        );
      }
      if (d.stopPrice != null) {
        views.push(new PriceAxisLabelView(source, d.stopPrice, settings.stopLine.color));
      }
    }

    return;
  }
  if (!selectedIds.has(d.id)) {
    return;
  }
  if (Number.isFinite(d.price)) {
    views.push(new PriceAxisLabelView(source, d.price, d.color));
  }
  if (d.price2 != null) {
    views.push(new PriceAxisLabelView(source, d.price2, d.color));
  }
  if (d.type === 'fibextension' && d.price3 != null) {
    views.push(new PriceAxisLabelView(source, d.price3, d.color));
  }
}

/**
 * Single series primitive that renders every user drawing (plus the in-flight
 * preview) on one canvas pass. Interaction state (hover/selection) is pushed
 * in by DrawingToolsManager.
 */
export class DrawingsPrimitive extends PluginBase {
  private _drawings: DrawingLine[] = [];
  private _editingId: string | null = null;
  private _preview: DrawingLine | null = null;
  private _selectedIds: Set<string> = new Set();
  private _hoveredId: string | null = null;
  private _intervalSec = 60;
  private _accountEquity = 0;
  private _accentColor = '#089981';
  private readonly _paneViews = [new DrawingsPaneView(this)];
  private _axisViews: PriceAxisLabelView[] = [];
  private _timeAxisViews: TimeAxisLabelView[] = [];
  private _resolveCtx: ResolveCtx | null = null;
  private readonly _anchorCache = new Map<string, number>();
  private _volumeSeries: VolumeSource | null = null;
  private _intrabar: IntrabarSource | null = null;
  private _stopIntrabar: (() => void) | null = null;

  private context(): ResolveCtx {
    return (this._resolveCtx ??= makeResolveCtx(
      this.chart,
      this.series,
      this._intervalSec,
      this._anchorCache,
      this._volumeSeries,
      this._intrabar,
    ));
  }

  setDrawings(drawings: DrawingLine[]): void {
    this._drawings = drawings;
    this._rebuildAxisViews();
    this.requestUpdate();
  }

  /** The drawing whose text is being edited in place is not painted. */
  setEditing(id: string | null): void {
    if (this._editingId !== id) {
      this._editingId = id;
      this.requestUpdate();
    }
  }

  setPreview(d: DrawingLine | null): void {
    this._preview = d;
    this.requestUpdate();
  }

  setSelected(ids: readonly string[]): void {
    this._selectedIds = new Set(ids);
    this._rebuildAxisViews();
    this.requestUpdate();
  }

  setHovered(id: string | null): void {
    if (this._hoveredId === id) {
      return;
    }
    this._hoveredId = id;
    this.requestUpdate();
  }

  setAccountEquity(equity: number): void {
    if (this._accountEquity === equity) {
      return;
    }
    this._accountEquity = equity;
    this.requestUpdate();
  }

  refreshPriceDisplay(): void {
    this._rebuildAxisViews();
    this.updateAllViews();
    this.requestUpdate();
  }

  setAccentColor(color: string): void {
    if (this._accentColor === color) {
      return;
    }
    this._accentColor = color;
    this.requestUpdate();
  }

  protected override dataUpdated(_scope: DataChangedScope): void {
    this._resolveCtx = null;
    if (_scope === 'full') {
      this._anchorCache.clear();
    }
    this.updateAllViews();
    this.requestUpdate();
  }

  /** Account context the position tool reads for its $-risk / size readout. */
  drawInfo(): DrawCtxInfo {
    const ctx = this.context();
    const seriesData = ctx.data;
    const positionCandles = seriesData
      .filter(
        (
          bar,
        ): bar is typeof bar & {
          time: number;
          open: number;
          high: number;
          low: number;
          close: number;
        } =>
          'open' in bar &&
          typeof bar.open === 'number' &&
          'high' in bar &&
          typeof bar.high === 'number' &&
          'low' in bar &&
          typeof bar.low === 'number' &&
          'close' in bar &&
          typeof bar.close === 'number' &&
          typeof bar.time === 'number',
      )
      .map((bar) => ({
        time: bar.time,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
      })) satisfies PositionCandle[];

    return {
      accountEquity: this._accountEquity,
      priceOffset: chartPriceOffset(this.series),
      accentColor: this._accentColor,
      priceFormat: (p: number) => this.series.priceFormatter().format(p),
      priceToY: (price: number) => this.series.priceToCoordinate(price),
      timeToX: (time: number) => timeToX(ctx, time),
      positionCandles,
    };
  }

  setVolumeSeries(series: VolumeSource | null): void {
    this._volumeSeries = series;
    this._resolveCtx = null;
    this.requestUpdate();
  }

  /** Lower-timeframe candles for volume profiles; repaints when data lands. */
  setIntrabarSource(source: IntrabarSource | null): void {
    this._stopIntrabar?.();
    this._intrabar = source;
    this._stopIntrabar = source?.subscribe(() => this.requestUpdate()) ?? null;
    this._resolveCtx = null;
    this.requestUpdate();
  }

  setIntervalSec(intervalSec: number): void {
    if (this._intervalSec === intervalSec) {
      return;
    }
    this._intervalSec = intervalSec;
    this._resolveCtx = null;
    this._anchorCache.clear();
    // The interval drives whitespace extrapolation of anchors past either data
    // edge — repaint so a timeframe switch re-resolves drawings immediately
    // rather than waiting for the next unrelated chart paint.
    this.requestUpdate();
  }

  updateAllViews(): void {
    for (const v of this._paneViews) {
      v.update();
    }
    for (const v of this._axisViews) {
      v.update();
    }
    for (const v of this._timeAxisViews) {
      v.update();
    }
  }

  /** Pane x for a unix-second time (whitespace-extrapolated like anchors). */
  timeCoordinate(time: number): number | null {
    return timeToX(this.context(), time);
  }

  timeAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this._timeAxisViews;
  }

  paneViews(): readonly ISeriesPrimitivePaneView[] {
    return this._paneViews;
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this._axisViews;
  }

  resolveEntries(): ResolvedEntry[] {
    const ctx = this.context();
    const entries = this._drawings
      .filter((d) => d.id !== this._editingId)
      .map((d) => resolveEntry(d, ctx, this._stateFor(d.id)));
    if (this._preview) {
      entries.push(resolveEntry(this._preview, ctx, 'preview'));
    }

    return entries;
  }

  private _stateFor(id: string): EntryState {
    if (this._selectedIds.has(id)) {
      return 'selected';
    }
    if (id === this._hoveredId) {
      return 'hovered';
    }

    return 'normal';
  }

  private _rebuildAxisViews(): void {
    const views: PriceAxisLabelView[] = [];
    for (const d of this._drawings) {
      appendAxisViews(views, d, this._selectedIds, this);
    }
    this._axisViews = views;
    this._timeAxisViews = this._drawings
      .filter(
        (d) =>
          d.type === 'vertical' &&
          d.time != null &&
          d.hidden !== true &&
          VERTICAL_OPTIONS.read(d).showTimeLabel,
      )
      .map((d) => new TimeAxisLabelView(this, d.time!, d.color));
  }
}
