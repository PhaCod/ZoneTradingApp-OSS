import {
  LineType,
  type IChartApi,
  type ISeriesApi,
  type ISeriesPrimitive,
  type Time,
  type LineWidth,
} from 'lightweight-charts';
import type { PineBars, PineOutputs, PinePlot, PineReference } from '../runtime/types.ts';
import { timeAtIndex, timeToX } from './coordinates.ts';
import {
  PineMarkersPrimitive,
  shapeMarkers,
  splitMarkerLabels,
  strategyMarkers,
  type PineMarker,
} from './markers.ts';
import { placedColors, withinShowLast } from './output-window.ts';
import {
  PineBandsPrimitive,
  PineDrawingsPrimitive,
  PineFillPrimitive,
  PineGeometry,
  type PineDrawingSet,
} from './primitives.ts';
import { setChartPriceDisplay } from '../../terminal/lib/chart-plugins/priceDisplay.ts';

type Series =
  | ISeriesApi<'Line'>
  | ISeriesApi<'Histogram'>
  | ISeriesApi<'Area'>
  | ISeriesApi<'Candlestick'>
  | ISeriesApi<'Bar'>;
const hidden = (display: string) =>
  ['none', 'data_window', 'status_line'].includes(display);
const width = (value: number): LineWidth =>
  Math.max(1, Math.min(4, Math.round(value || 1))) as LineWidth;
const rgba = (color: string | null | undefined, fallback = '#006fee') =>
  typeof color === 'string' && color ? color : fallback;
/** Lightweight Charts LineStyle values for Pine's plot linestyle. */
const LINE_STYLES: Readonly<Record<string, number>> = { solid: 0, dotted: 1, dashed: 2 };

/** Owns only this Pine instance's series/primitives. Never mutates the chart's candles. */
export class PineRenderer {
  private series = new Map<string, { kind: string; series: Series; points: unknown[] }>();
  private primitives: ISeriesPrimitive<Time>[] = [];
  private anchor: ISeriesApi<'Line'>;
  private geometry: PineGeometry | null = null;
  private output: PineOutputs | null = null;

  private readonly chart: IChartApi;
  private readonly overlay: boolean;
  private readonly scriptOverlay: boolean;
  private readonly seconds: number;

  constructor(
    chart: IChartApi,
    overlay: boolean,
    scriptOverlay: boolean,
    seconds: number,
  ) {
    this.chart = chart;
    this.overlay = overlay;
    this.scriptOverlay = scriptOverlay;
    this.seconds = seconds;
    this.anchor = chart.addLineSeries({
      color: 'transparent',
      lineVisible: false,
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
      // The anchor needs real values (see update) but must never widen a scale.
      autoscaleInfoProvider: () => null,
    });
  }

  update(
    output: PineOutputs,
    bars: PineBars,
    style: { color?: string; lineWidth?: number } = {},
  ): void {
    this.output = output;
    this.clearPrimitives();
    this.geometry = new PineGeometry(this.chart, bars, this.seconds);
    // Invisible anchor supplies the price transform for drawings. Lightweight
    // Charts converts prices only for a series with a first value, so it carries
    // the closes (matching the candle series' percentage base) while its
    // autoscale provider keeps that range out of an oscillator's scale.
    this.anchor.setData(
      bars.t.map((time, index) => {
        const value = bars.c[index];

        return Number.isFinite(value)
          ? { time: time as Time, value: value! }
          : { time: time as Time };
      }),
    );
    const keep = new Set<string>();
    for (const plot of output.plots) {
      if (hidden(plot.display) || this.overlay !== (plot.overlay || this.scriptOverlay)) {
        continue;
      }
      const key = `plot:${plot.id}`;
      keep.add(key);
      const kind = ['histogram', 'columns'].includes(plot.style)
        ? 'Histogram'
        : ['area', 'areabr'].includes(plot.style)
          ? 'Area'
          : 'Line';
      const series = this.getSeries(key, kind);
      const color = rgba(style.color ?? plot.color);
      // trackprice: TradingView's dotted horizontal line at the plot's latest value.
      const track = {
        priceLineVisible: !!plot.trackprice,
        priceLineStyle: 1,
        priceLineWidth: 1 as LineWidth,
        priceLineColor: color,
      };
      if (kind === 'Line') {
        (series as ISeriesApi<'Line'>).applyOptions({
          color,
          lineWidth: width(style.lineWidth ?? plot.linewidth),
          lineStyle: LINE_STYLES[plot.linestyle ?? ''] ?? 0,
          lineType: plot.style.includes('step') ? LineType.WithSteps : LineType.Simple,
          lineVisible: !['circles', 'cross'].includes(plot.style),
          pointMarkersVisible: ['circles', 'cross'].includes(plot.style),
          ...track,
        });
      } else if (kind === 'Histogram') {
        (series as ISeriesApi<'Histogram'>).applyOptions({
          color,
          base: plot.histbase || 0,
          ...track,
        });
      } else {
        (series as ISeriesApi<'Area'>).applyOptions({
          lineColor: color,
          topColor: color,
          bottomColor: 'transparent',
          lineWidth: width(style.lineWidth ?? plot.linewidth),
          lineStyle: LINE_STYLES[plot.linestyle ?? ''] ?? 0,
          ...track,
        });
      }
      const points = this.plotPoints(plot, bars, style.color);
      this.setData(key, series, points);
    }
    if (this.overlay === this.scriptOverlay) {
      for (const hline of output.hlines) {
        if (hidden(hline.display) || !Number.isFinite(hline.price)) {
          continue;
        }
        const key = `hline:${hline.id}`;
        keep.add(key);
        const series = this.getSeries(key, 'Line') as ISeriesApi<'Line'>;
        series.applyOptions({
          color: rgba(hline.color),
          lineWidth: width(hline.linewidth),
          lineStyle:
            hline.linestyle === 'dashed' ? 2 : hline.linestyle === 'dotted' ? 1 : 0,
        });
        this.setData(
          key,
          series,
          bars.t.map((time) => ({ time: time as Time, value: hline.price })),
        );
      }
      for (const [index, candle] of output.candles.entries()) {
        if (hidden(candle.display)) {
          continue;
        }
        const key = `candle:${index}`;
        keep.add(key);
        const series = this.getSeries(key, candle.kind === 'bar' ? 'Bar' : 'Candlestick');
        this.setData(
          key,
          series,
          bars.t.map((time, i) => {
            if (
              !Number.isFinite(candle.c[i]) ||
              !withinShowLast(i, bars.t.length, candle.showLast)
            ) {
              return { time: time as Time };
            }
            // Pine draws wicks and borders in the candle colour unless they are given.
            const color = rgba(candle.colors?.[i]);

            return {
              time: time as Time,
              open: candle.o[i],
              high: candle.h[i],
              low: candle.l[i],
              close: candle.c[i],
              color,
              wickColor: rgba(candle.wickcolors?.[i], color),
              borderColor: rgba(candle.bordercolors?.[i], color),
            };
          }),
        );
      }
      output.bgcolors.forEach((background) => {
        if (hidden(background.display ?? 'all')) {
          return;
        }
        this.attach(
          new PineBandsPrimitive(
            this.geometry!,
            placedColors(background, bars.t.length) ?? [],
          ),
        );
      });
      output.fills
        .filter((fill) => !hidden(fill.display))
        .forEach((fill) => {
          this.attach(
            new PineFillPrimitive(
              this.geometry!,
              fill,
              this.valuesOf(fill.a),
              this.valuesOf(fill.b),
            ),
          );
        });
      this.drawings(output, bars);
      this.barColors(output, bars, keep);
    } else if (this.overlay) {
      // force_overlay drawing objects from an oscillator belong on the price chart.
      this.drawings(output, bars, true);
    }
    for (const [key, record] of this.series) {
      if (!keep.has(key)) {
        this.chart.removeSeries(record.series);
        this.series.delete(key);
      }
    }
  }

  /** Per-bar values of a fill() endpoint; plots honour their offset. */
  private valuesOf(reference: PineReference | null): (index: number) => number {
    if (reference?.hline !== undefined) {
      const price = this.output?.hlines[reference.hline]?.price ?? NaN;

      return () => price;
    }
    const plot =
      reference?.plot === undefined
        ? undefined
        : this.output?.plots.find((entry) => entry.id === reference.plot);

    return plot ? (index) => plot.values[index - (plot.offset || 0)] ?? NaN : () => NaN;
  }

  private plotPoints(plot: PinePlot, bars: PineBars, override?: string) {
    const breaks = ['linebr', 'steplinebr', 'areabr'].includes(plot.style);

    const count = plot.values.length;

    return Array.from(plot.values, (value, index) => {
      if (!withinShowLast(index, count, plot.showLast)) {
        return null;
      }
      const time = timeAtIndex(bars, index + (plot.offset || 0), this.seconds);
      if (time === null || !Number.isFinite(value)) {
        return breaks && time !== null ? { time: time as Time } : null;
      }

      return {
        time: time as Time,
        value,
        color: rgba(override ?? plot.colors?.[index] ?? plot.color),
      };
    }).filter((point) => point !== null);
  }

  private drawings(output: PineOutputs, bars: PineBars, forceOnly = false) {
    const drawings =
      output.drawings && typeof output.drawings === 'object'
        ? (output.drawings as Record<string, unknown[]>)
        : {};
    const filtered = Object.fromEntries(
      Object.entries(drawings).map(([key, objects]) => [
        key,
        objects.filter((object) => {
          const force = !!(object as { fo?: boolean }).fo;

          return forceOnly ? force : !force || this.overlay;
        }),
      ]),
    );
    // Marker-style labels and plot shapes use the project's marker primitive; bubbles,
    // text labels and the other drawing objects stay on the imported primitive.
    const split = splitMarkerLabels(filtered.labels ?? [], bars, this.seconds);
    const labels: unknown[] = split.labels;
    const markers: PineMarker[] = split.markers;
    if (!forceOnly) {
      const shapes = shapeMarkers(output, bars, this.seconds, this.overlay);
      labels.push(...shapes.labels);
      markers.push(...shapes.markers);
    }
    if (this.overlay) {
      // Strategy orders belong on the price chart, also for an oscillator strategy.
      markers.push(...strategyMarkers(output, bars));
    }
    this.attach(
      new PineDrawingsPrimitive(this.geometry!, {
        ...filtered,
        labels,
      } as PineDrawingSet),
    );
    if (markers.length) {
      const layer = new PineMarkersPrimitive((time) =>
        timeToX(this.chart, bars, time, this.seconds),
      );
      layer.set(
        markers.map((marker) => {
          const color = rgba(marker.color);

          return { ...marker, color, textColor: rgba(marker.textColor, color) };
        }),
      );
      this.attach(layer);
    }
  }

  private barColors(output: PineOutputs, bars: PineBars, keep: Set<string>) {
    const placed = output.barcolors
      .filter((entry) => !hidden(entry.display ?? 'all'))
      .map((entry) => placedColors(entry, bars.t.length));
    if (!placed.some((colors) => colors?.some(Boolean))) {
      return;
    }
    const key = 'barcolors';
    keep.add(key);
    const series = this.getSeries(key, 'Candlestick');
    this.setData(
      key,
      series,
      bars.t.map((time, index) => {
        const color = placed
          .map((colors) => colors?.[index])
          .filter(Boolean)
          .at(-1);

        return color
          ? {
              time: time as Time,
              open: bars.o[index],
              high: bars.h[index],
              low: bars.l[index],
              close: bars.c[index],
              color,
              wickColor: color,
              borderColor: color,
            }
          : { time: time as Time };
      }),
    );
  }

  private getSeries(key: string, kind: string): Series {
    const previous = this.series.get(key);
    if (previous?.kind === kind) {
      return previous.series;
    }
    if (previous) {
      this.chart.removeSeries(previous.series);
    }
    const options = {
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
    };
    const series =
      kind === 'Histogram'
        ? this.chart.addHistogramSeries(options)
        : kind === 'Area'
          ? this.chart.addAreaSeries(options)
          : kind === 'Candlestick'
            ? this.chart.addCandlestickSeries(options)
            : kind === 'Bar'
              ? this.chart.addBarSeries(options)
              : this.chart.addLineSeries(options);
    this.series.set(key, { kind, series, points: [] });

    return series;
  }

  private setData(key: string, series: Series, points: unknown[]) {
    const record = this.series.get(key)!;
    const previous = record.points;
    const tail =
      previous.length > 0 &&
      points.length >= previous.length &&
      points.length <= previous.length + 1 &&
      previous
        .slice(0, -1)
        .every((point, i) => JSON.stringify(point) === JSON.stringify(points[i])) &&
      (previous.at(-1) as { time: number })?.time ===
        (points[previous.length - 1] as { time: number })?.time;
    if (tail) {
      for (const point of points.slice(previous.length - 1)) {
        series.update(point as never);
      }
    } else {
      series.setData(points as never);
    }
    record.points = points;
  }

  private attach(primitive: ISeriesPrimitive<Time>) {
    this.anchor.attachPrimitive(primitive);
    this.primitives.push(primitive);
  }

  private clearPrimitives() {
    this.primitives.forEach((primitive) => {
      try {
        this.anchor.detachPrimitive(primitive);
      } catch {
        // The parent chart is disposed before child effects on layout changes.
      }
    });
    this.primitives = [];
  }

  dispose(): void {
    this.clear();
    this.removeSeries(this.anchor);
  }

  clear(): void {
    this.clearPrimitives();
    this.series.forEach((record) => this.removeSeries(record.series));
    this.series.clear();
  }

  setPriceDisplay(offset: number, digits: number): void {
    if (!this.overlay) {
      return;
    }
    setChartPriceDisplay(this.anchor, offset, digits, 10 ** -digits);
    this.series.forEach((record) =>
      setChartPriceDisplay(record.series, offset, digits, 10 ** -digits),
    );
  }

  private removeSeries(series: Series): void {
    try {
      this.chart.removeSeries(series);
    } catch {
      // Native chart ownership belongs to ChartPanel; it may already be gone.
    }
  }
}
