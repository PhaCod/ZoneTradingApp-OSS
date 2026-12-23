import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type {
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitivePaneRenderer,
  ISeriesPrimitivePaneView,
  MouseEventParams,
  SeriesAttachedParameter,
  SeriesPrimitivePaneViewZOrder,
  Time,
} from 'lightweight-charts';
import { positionsLine } from '../helpers/dimensions/positions.ts';
import { convertTime, formattedDateAndTime } from '../helpers/time.ts';
import { formatChartPrice } from '../priceDisplay.ts';
import { ohlcvTooltipContent, type OhlcvValues } from './ohlcv-content.ts';
import type { TooltipOptions } from './tooltip-element.ts';
import { TooltipElement } from './tooltip-element.ts';

class TooltipCrosshairLinePaneRenderer implements ISeriesPrimitivePaneRenderer {
  _data: TooltipCrosshairLineData;

  constructor(data: TooltipCrosshairLineData) {
    this._data = data;
  }

  draw(target: CanvasRenderingTarget2D) {
    if (!this._data.visible) {
      return;
    }
    target.useBitmapCoordinateSpace((scope) => {
      const ctx = scope.context;
      const crosshairPos = positionsLine(this._data.x, scope.horizontalPixelRatio, 1);
      ctx.fillStyle = this._data.color;
      ctx.fillRect(
        crosshairPos.position,
        this._data.topMargin * scope.verticalPixelRatio,
        crosshairPos.length,
        scope.bitmapSize.height,
      );
    });
  }
}

class MultiTouchCrosshairPaneView implements ISeriesPrimitivePaneView {
  _data: TooltipCrosshairLineData;
  constructor(data: TooltipCrosshairLineData) {
    this._data = data;
  }

  update(data: TooltipCrosshairLineData): void {
    this._data = data;
  }

  renderer(): ISeriesPrimitivePaneRenderer | null {
    return new TooltipCrosshairLinePaneRenderer(this._data);
  }

  zOrder(): SeriesPrimitivePaneViewZOrder {
    return 'bottom';
  }
}

interface TooltipCrosshairLineData {
  x: number;
  visible: boolean;
  color: string;
  topMargin: number;
}

const defaultOptions: TooltipPrimitiveOptions = {
  lineColor: 'rgba(0, 0, 0, 0.2)',
  dark: false,
};

export interface TooltipPrimitiveOptions {
  lineColor: string;
  tooltip?: Partial<TooltipOptions>;
  dark: boolean;
  /** Chart display-timezone formatter; falls back to the browser's local time. */
  formatTime?: (time: Time) => string;
  volumeSeries?: () => ISeriesApi<'Histogram'> | null;
}

function numberField(data: object, key: string): number | undefined {
  const value = (data as Record<string, unknown>)[key];

  return typeof value === 'number' ? value : undefined;
}

export class TooltipPrimitive implements ISeriesPrimitive<Time> {
  private _options: TooltipPrimitiveOptions;
  private _tooltip: TooltipElement | undefined = undefined;
  _paneViews: MultiTouchCrosshairPaneView[];
  _data: TooltipCrosshairLineData = {
    x: 0,
    visible: false,
    color: 'rgba(0, 0, 0, 0.2)',
    topMargin: 0,
  };
  _attachedParams: SeriesAttachedParameter<Time> | undefined;

  constructor(options: Partial<TooltipPrimitiveOptions>) {
    this._options = {
      ...defaultOptions,
      ...options,
    };
    this._paneViews = [new MultiTouchCrosshairPaneView(this._data)];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    // Crosshair line visibility is merged by ChartPanel (crosshair-overrides.ts).
    this._attachedParams = param;
    param.chart.subscribeCrosshairMove(this._moveHandler);
    this._createTooltipElement();
  }

  detached(): void {
    const chart = this.chart();
    if (chart) {
      chart.unsubscribeCrosshairMove(this._moveHandler);
    }
    this._tooltip?.destroy();
    this._tooltip = undefined;
    this._attachedParams = undefined;
  }

  paneViews() {
    return this._paneViews;
  }

  updateAllViews() {
    this._paneViews.forEach((pw) => pw.update(this._data));
  }

  setData(data: TooltipCrosshairLineData) {
    this._data = data;
    this.updateAllViews();
    this._attachedParams?.requestUpdate();
  }

  currentColor() {
    return this._options.lineColor;
  }

  chart() {
    return this._attachedParams?.chart;
  }

  series() {
    return this._attachedParams?.series;
  }

  applyOptions(options: Partial<TooltipPrimitiveOptions>) {
    this._options = {
      ...this._options,
      ...options,
    };
    if (this._tooltip) {
      this._tooltip.applyOptions({ ...this._options.tooltip });
    }
  }

  private _moveHandler = (param: MouseEventParams) => this._onMouseMove(param);

  private _hideTooltip() {
    if (!this._tooltip) {
      return;
    }
    this._tooltip.updateTooltipContent({
      title: '',
      price: '',
      details: '',
      date: '',
      time: '',
    });
    this._tooltip.updatePosition({
      paneX: 0,
      paneY: 0,
      visible: false,
    });
  }

  private _hideCrosshair() {
    this._hideTooltip();
    this.setData({
      x: 0,
      visible: false,
      color: this.currentColor(),
      topMargin: 0,
    });
  }

  private _onMouseMove(param: MouseEventParams) {
    const chart = this.chart();
    const series = this.series();
    const logical = param.logical;
    if (logical == null || !chart || !series) {
      this._hideCrosshair();

      return;
    }
    const data = param.seriesData.get(series);
    if (!data) {
      this._hideCrosshair();

      return;
    }
    const volumeSeries = this._options.volumeSeries?.();
    const volumeData = volumeSeries ? param.seriesData.get(volumeSeries) : undefined;
    const values: OhlcvValues = {
      open: numberField(data, 'open'),
      high: numberField(data, 'high'),
      low: numberField(data, 'low'),
      close: numberField(data, 'close'),
      value: numberField(data, 'value'),
      volume: volumeData ? numberField(volumeData, 'value') : undefined,
    };
    const { price, details } = ohlcvTooltipContent(values, (value) =>
      formatChartPrice(series, value),
    );
    const coordinate = chart.timeScale().logicalToCoordinate(logical);
    const [date, time]: [string, string] =
      param.time !== undefined && this._options.formatTime
        ? [this._options.formatTime(param.time), '']
        : formattedDateAndTime(param.time ? convertTime(param.time) : undefined);
    if (this._tooltip) {
      const tooltipOptions = this._tooltip.options();
      const topMargin =
        tooltipOptions.followMode == 'top' ? tooltipOptions.topOffset + 10 : 0;
      this.setData({
        x: coordinate ?? 0,
        visible: coordinate !== null,
        color: this.currentColor(),
        topMargin,
      });
      this._tooltip.updateTooltipContent({
        price,
        details,
        date,
        time,
      });
      this._tooltip.updatePosition({
        paneX: param.point?.x ?? 0,
        paneY: param.point?.y ?? 0,
        visible: true,
      });
    }
  }

  private _createTooltipElement() {
    const chart = this.chart();
    if (!chart) {
      throw new Error('Unable to create Tooltip element. Chart not attached');
    }
    this._tooltip = new TooltipElement(chart, {
      dark: this._options.dark,
      ...this._options.tooltip,
    });
  }
}
