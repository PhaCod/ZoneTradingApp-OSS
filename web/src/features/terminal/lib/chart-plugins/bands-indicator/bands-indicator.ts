import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type {
  BarData,
  DataChangedScope,
  ISeriesPrimitive,
  ISeriesPrimitivePaneRenderer,
  ISeriesPrimitivePaneView,
  LineData,
  SeriesAttachedParameter,
  SeriesDataItemTypeMap,
  SeriesPrimitivePaneViewZOrder,
  SeriesType,
  Time,
} from 'lightweight-charts';
import { MismatchDirection } from 'lightweight-charts';
import { PluginBase } from '../plugin-base.ts';
import { bollingerAt, type BollingerPoint } from './bollinger.ts';

interface BandRendererPoint {
  x: number;
  upper: number;
  middle: number;
  lower: number;
}

class BandsIndicatorPaneRenderer implements ISeriesPrimitivePaneRenderer {
  private readonly _points: readonly BandRendererPoint[];
  private readonly _options: Required<BandsIndicatorOptions>;

  constructor(
    points: readonly BandRendererPoint[],
    options: Required<BandsIndicatorOptions>,
  ) {
    this._points = points;
    this._options = options;
  }

  draw() {}

  drawBackground(target: CanvasRenderingTarget2D) {
    const points = this._points;
    if (points.length < 2) {
      return;
    }
    target.useMediaCoordinateSpace(({ context: ctx }) => {
      const region = new Path2D();
      region.moveTo(points[0]!.x, points[0]!.upper);
      for (const point of points) {
        region.lineTo(point.x, point.upper);
      }
      for (let index = points.length - 1; index >= 0; index -= 1) {
        region.lineTo(points[index]!.x, points[index]!.lower);
      }
      region.closePath();
      ctx.fillStyle = this._options.fillColor;
      ctx.fill(region);

      const stroke = (pick: (point: BandRendererPoint) => number, dash: number[]) => {
        ctx.beginPath();
        ctx.setLineDash(dash);
        points.forEach((point, index) =>
          index === 0
            ? ctx.moveTo(point.x, pick(point))
            : ctx.lineTo(point.x, pick(point)),
        );
        ctx.stroke();
      };
      ctx.lineWidth = this._options.lineWidth;
      ctx.strokeStyle = this._options.lineColor;
      stroke((point) => point.upper, []);
      stroke((point) => point.lower, []);
      ctx.strokeStyle = this._options.middleColor;
      stroke((point) => point.middle, [4, 3]);
      ctx.setLineDash([]);
    });
  }
}

function lowerBound(times: readonly number[], target: number): number {
  let low = 0;
  let high = times.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (times[mid]! < target) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }

  return low;
}

class BandsIndicatorPaneView implements ISeriesPrimitivePaneView {
  private _points: BandRendererPoint[] = [];
  private readonly _source: BandsIndicator;

  constructor(source: BandsIndicator) {
    this._source = source;
  }

  update() {
    const source = this._source;
    const series = source.series;
    const timeScale = source.chart.timeScale();
    const range = timeScale.getVisibleRange();
    let start = 0;
    let end = source._times.length;
    // Project only the visible window (plus one bar either side).
    if (range && typeof range.from === 'number' && typeof range.to === 'number') {
      start = Math.max(0, lowerBound(source._times, range.from) - 1);
      end = Math.min(source._times.length, lowerBound(source._times, range.to) + 2);
    }
    const points: BandRendererPoint[] = [];
    for (let index = start; index < end; index += 1) {
      const band = source._bands[index];
      if (!band) {
        continue;
      }
      const x = timeScale.timeToCoordinate(source._times[index] as Time);
      const upper = series.priceToCoordinate(band.upper);
      const middle = series.priceToCoordinate(band.middle);
      const lower = series.priceToCoordinate(band.lower);
      if (x === null || upper === null || middle === null || lower === null) {
        continue;
      }
      points.push({ x, upper, middle, lower });
    }
    this._points = points;
  }

  renderer() {
    return new BandsIndicatorPaneRenderer(this._points, this._source._options);
  }

  zOrder(): SeriesPrimitivePaneViewZOrder {
    return 'bottom';
  }
}

function extractPrice(dataPoint: SeriesDataItemTypeMap[SeriesType]): number | undefined {
  if ((dataPoint as BarData).close !== undefined) {
    return (dataPoint as BarData).close;
  }
  if ((dataPoint as LineData).value !== undefined) {
    return (dataPoint as LineData).value;
  }

  return undefined;
}

export interface BandsIndicatorOptions {
  period?: number;
  multiplier?: number;
  lineColor?: string;
  middleColor?: string;
  fillColor?: string;
  lineWidth?: number;
}

const defaults: Required<BandsIndicatorOptions> = {
  period: 20,
  multiplier: 2,
  lineColor: 'rgba(41, 98, 255, 0.75)',
  middleColor: 'rgba(255, 109, 0, 0.75)',
  fillColor: 'rgba(41, 98, 255, 0.06)',
  lineWidth: 1,
};

/**
 * Bollinger Bands overlay on the main price series. It deliberately provides no
 * autoscaleInfo: the bands follow the candles' own price scale instead of
 * stretching it.
 */
export class BandsIndicator extends PluginBase implements ISeriesPrimitive<Time> {
  _paneViews: BandsIndicatorPaneView[];
  _options: Required<BandsIndicatorOptions>;
  _times: number[] = [];
  _closes: number[] = [];
  _bands: Array<BollingerPoint | null> = [];

  constructor(options: BandsIndicatorOptions = {}) {
    super();
    this._options = { ...defaults, ...options };
    this._paneViews = [new BandsIndicatorPaneView(this)];
  }

  updateAllViews() {
    this._paneViews.forEach((pw) => pw.update());
  }

  paneViews() {
    return this._paneViews;
  }

  attached(p: SeriesAttachedParameter<Time>): void {
    super.attached(p);
    this.dataUpdated('full');
  }

  dataUpdated(scope: DataChangedScope) {
    if (scope === 'update' && this._updateLatest()) {
      this.requestUpdate();

      return;
    }
    this._times = [];
    this._closes = [];
    for (const point of this.series.data()) {
      const price = extractPrice(point);
      if (price === undefined || typeof point.time !== 'number') {
        continue;
      }
      this._times.push(point.time);
      this._closes.push(price);
    }
    this._bands = this._closes.map((_, index) => this._bandAt(index));
    this.requestUpdate();
  }

  private _bandAt(index: number): BollingerPoint | null {
    return bollingerAt(
      this._closes,
      index,
      this._options.period,
      this._options.multiplier,
    );
  }

  /** Live ticks recompute only the last window. */
  private _updateLatest(): boolean {
    const latest = this.series.dataByIndex(
      Number.MAX_SAFE_INTEGER,
      MismatchDirection.NearestLeft,
    );
    const lastTime = this._times.at(-1);
    const price = latest ? extractPrice(latest) : undefined;
    if (
      !latest ||
      price === undefined ||
      lastTime === undefined ||
      typeof latest.time !== 'number'
    ) {
      return false;
    }
    if (latest.time === lastTime) {
      this._closes[this._closes.length - 1] = price;
    } else if (latest.time > lastTime) {
      this._times.push(latest.time);
      this._closes.push(price);
      this._bands.push(null);
    } else {
      return false;
    }
    const last = this._closes.length - 1;
    this._bands[last] = this._bandAt(last);

    return true;
  }
}
