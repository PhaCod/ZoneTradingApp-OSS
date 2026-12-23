import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type {
  Coordinate,
  DataChangedScope,
  ISeriesPrimitive,
  ISeriesPrimitivePaneRenderer,
  ISeriesPrimitivePaneView,
  SeriesAttachedParameter,
  SeriesPrimitivePaneViewZOrder,
  Time,
} from 'lightweight-charts';
import { MismatchDirection } from 'lightweight-charts';
import { PluginBase } from '../plugin-base.ts';

interface SessionHighlightingRendererData {
  x: Coordinate | number;
  color: string;
}

class SessionHighlightingPaneRenderer implements ISeriesPrimitivePaneRenderer {
  _viewData: SessionHighlightingViewData;
  constructor(data: SessionHighlightingViewData) {
    this._viewData = data;
  }
  draw(target: CanvasRenderingTarget2D) {
    const points: SessionHighlightingRendererData[] = this._viewData.data;
    target.useBitmapCoordinateSpace((scope) => {
      const ctx = scope.context;
      const height = scope.bitmapSize.height;
      const halfWidth = (scope.horizontalPixelRatio * this._viewData.barWidth) / 2;
      const maxX = scope.bitmapSize.width;
      points.forEach((point) => {
        if (point.color === 'transparent') {
          return;
        }
        const xScaled = point.x * scope.horizontalPixelRatio;
        if (xScaled < -halfWidth - 1 || xScaled > maxX + halfWidth + 1) {
          return;
        }
        ctx.fillStyle = point.color;
        const x1 = Math.max(0, Math.round(xScaled - halfWidth));
        const x2 = Math.min(maxX, Math.round(xScaled + halfWidth));
        ctx.fillRect(x1, 0, x2 - x1, height);
      });
    });
  }
}

interface SessionHighlightingViewData {
  data: SessionHighlightingRendererData[];
  barWidth: number;
}

/** Index of the first item with time >= target (times are ascending numbers). */
function lowerBound(items: readonly BackgroundData[], target: number): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if ((items[mid]!.time as number) < target) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }

  return low;
}

class SessionHighlightingPaneView implements ISeriesPrimitivePaneView {
  _source: SessionHighlighting;
  _data: SessionHighlightingViewData = { data: [], barWidth: 6 };

  constructor(source: SessionHighlighting) {
    this._source = source;
  }

  update() {
    const timeScale = this._source.chart.timeScale();
    const colors = this._source._backgroundColors;
    const range = timeScale.getVisibleRange();
    let start = 0;
    let end = colors.length;
    // Only map the visible bars (plus one either side) instead of the full history.
    if (range && typeof range.from === 'number' && typeof range.to === 'number') {
      start = Math.max(0, lowerBound(colors, range.from) - 1);
      end = Math.min(colors.length, lowerBound(colors, range.to) + 2);
    }
    const data: SessionHighlightingRendererData[] = [];
    for (let index = start; index < end; index += 1) {
      const item = colors[index]!;
      const x = timeScale.timeToCoordinate(item.time);
      if (x !== null) {
        data.push({ x, color: item.color });
      }
    }
    this._data.data = data;
    const visible = timeScale.getVisibleLogicalRange();
    this._data.barWidth =
      visible && visible.to > visible.from
        ? timeScale.width() / (visible.to - visible.from)
        : 6;
  }

  renderer() {
    return new SessionHighlightingPaneRenderer(this._data);
  }

  zOrder(): SeriesPrimitivePaneViewZOrder {
    return 'bottom';
  }
}

interface BackgroundData {
  time: Time;
  color: string;
}

export type SessionHighlighter = (date: Time) => string;

export class SessionHighlighting extends PluginBase implements ISeriesPrimitive<Time> {
  _paneViews: SessionHighlightingPaneView[];
  _backgroundColors: BackgroundData[] = [];
  _highlighter: SessionHighlighter;

  constructor(highlighter: SessionHighlighter) {
    super();
    this._highlighter = highlighter;
    this._paneViews = [new SessionHighlightingPaneView(this)];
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
    this._backgroundColors = this.series.data().map((dataPoint) => ({
      time: dataPoint.time,
      color: this._highlighter(dataPoint.time),
    }));
    this.requestUpdate();
  }

  /** Live ticks only touch the last bar: recolour or append it without a full scan. */
  private _updateLatest(): boolean {
    const latest = this.series.dataByIndex(
      Number.MAX_SAFE_INTEGER,
      MismatchDirection.NearestLeft,
    );
    const previous = this._backgroundColors.at(-1);
    if (!latest || !previous || typeof latest.time !== 'number') {
      return false;
    }
    const entry = { time: latest.time, color: this._highlighter(latest.time) };
    if (latest.time === previous.time) {
      this._backgroundColors[this._backgroundColors.length - 1] = entry;

      return true;
    }
    if (latest.time > (previous.time as number)) {
      this._backgroundColors.push(entry);

      return true;
    }

    return false;
  }
}
