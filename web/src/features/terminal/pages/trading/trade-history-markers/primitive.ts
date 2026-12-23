import type {
  ISeriesApi,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';

/** One closed trade in chart seconds and broker prices. */
export interface HistoryTrade {
  id: string;
  /** LONG: opened by a buy deal, closed by a sell deal. */
  long: boolean;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
}

const BUY = '#2962ff';
const SELL = '#f23645';

type DrawTarget = {
  useMediaCoordinateSpace: (
    draw: (scope: {
      context: CanvasRenderingContext2D;
      mediaSize: { width: number; height: number };
    }) => void,
  ) => void;
};

/** Index of the last bar opening at or before `time`, or -1 before the first bar. */
export function barAtOrBefore(times: readonly number[], time: number): number {
  let low = 0;
  let high = times.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (times[middle]! <= time) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  return found;
}

function arrow(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  up: boolean,
  color: string,
) {
  // MT5-style deal arrow: the tip touches the deal price.
  const size = 6;
  const direction = up ? 1 : -1;
  context.fillStyle = color;
  context.beginPath();
  context.moveTo(x, y);
  context.lineTo(x - size, y + direction * size);
  context.lineTo(x - size / 3, y + direction * size);
  context.lineTo(x - size / 3, y + direction * size * 2);
  context.lineTo(x + size / 3, y + direction * size * 2);
  context.lineTo(x + size / 3, y + direction * size);
  context.lineTo(x + size, y + direction * size);
  context.closePath();
  context.fill();
}

/** Entry/exit deal arrows joined by a dotted line, like MT5's trade history. */
export class TradeHistoryPrimitive implements ISeriesPrimitive<Time> {
  private series: ISeriesApi<SeriesType> | null = null;
  private chart: SeriesAttachedParameter<Time>['chart'] | null = null;
  private request: (() => void) | null = null;
  private trades: readonly HistoryTrade[] = [];
  private times: readonly number[] = [];

  attached(parameters: SeriesAttachedParameter<Time>): void {
    this.series = parameters.series;
    this.chart = parameters.chart;
    this.request = parameters.requestUpdate;
  }

  detached(): void {
    this.series = null;
    this.chart = null;
    this.request = null;
  }

  updateAllViews(): void {}

  set(trades: readonly HistoryTrade[], times: readonly number[]): void {
    this.trades = trades;
    this.times = times;
    this.request?.();
  }

  private x(time: number): number | null {
    const index = barAtOrBefore(this.times, time);
    if (index < 0 || !this.chart) {
      return null;
    }

    return this.chart.timeScale().timeToCoordinate(this.times[index] as Time);
  }

  paneViews() {
    return [
      {
        zOrder: () => 'top' as const,
        renderer: () => ({
          draw: (target: DrawTarget) =>
            target.useMediaCoordinateSpace(({ context, mediaSize }) =>
              this.draw(context, mediaSize.width),
            ),
        }),
      },
    ];
  }

  private draw(context: CanvasRenderingContext2D, width: number) {
    const series = this.series;
    if (!series || !this.trades.length) {
      return;
    }
    context.save();
    for (const trade of this.trades) {
      const x1 = this.x(trade.entryTime);
      const x2 = this.x(trade.exitTime);
      const y1 = series.priceToCoordinate(trade.entryPrice);
      const y2 = series.priceToCoordinate(trade.exitPrice);
      if (x1 === null || x2 === null || y1 === null || y2 === null) {
        continue;
      }
      if (Math.max(x1, x2) < -20 || Math.min(x1, x2) > width + 20) {
        continue;
      }
      const color = trade.long ? BUY : SELL;
      context.strokeStyle = color;
      context.lineWidth = 1;
      context.setLineDash([2, 3]);
      context.beginPath();
      context.moveTo(x1, y1);
      context.lineTo(x2, y2);
      context.stroke();
      context.setLineDash([]);
      // Buy deals point up from below in blue, sell deals point down in red.
      arrow(context, x1, y1, trade.long, trade.long ? BUY : SELL);
      arrow(context, x2, y2, !trade.long, trade.long ? SELL : BUY);
    }
    context.restore();
  }
}
