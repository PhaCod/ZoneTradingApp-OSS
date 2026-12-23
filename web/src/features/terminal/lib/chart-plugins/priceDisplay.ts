import type { ISeriesApi, SeriesType } from 'lightweight-charts';
import type { DrawingLine } from '../../pages/trading/constants.ts';

const displays = new WeakMap<object, { offset: number; digits: number }>();
type PriceSeries = { priceFormatter(): { format(price: number): string } };

export function chartPriceOffset(series: object): number {
  return displays.get(series)?.offset ?? 0;
}

/** Change only formatting. Data, coordinates, fills and trade prices stay in broker space. */
export function setChartPriceDisplay(
  series: ISeriesApi<SeriesType>,
  offset: number,
  digits: number,
  minMove: number,
): void {
  displays.set(series, { offset, digits });
  series.applyOptions({
    priceFormat:
      offset === 0
        ? { type: 'price', precision: digits, minMove }
        : {
            type: 'custom',
            minMove,
            formatter: (price: number) => (price + offset).toFixed(digits),
          },
  });
}

export function formatChartPrice(
  series: PriceSeries,
  price: number,
  precision?: number,
): string {
  const config = displays.get(series);
  if (precision != null) {
    return (price + (config?.offset ?? 0)).toFixed(
      Math.max(0, Math.min(12, Math.round(precision))),
    );
  }

  return config
    ? (price + config.offset).toFixed(config.digits)
    : series.priceFormatter().format(price);
}

/** Distances are invariant under a price offset; never feed them to an absolute-price formatter. */
export function formatChartDistance(series: PriceSeries, distance: number): string {
  const config = displays.get(series);

  return config
    ? distance.toFixed(config.digits)
    : series.priceFormatter().format(distance);
}

const PRICE_KEYS = ['price', 'price2', 'price3', 'stopPrice', 'targetPrice'] as const;

/** Project only the selected drawing's editor; stored anchors remain in broker space. */
export function displayDrawingPrices(drawing: DrawingLine, offset: number): DrawingLine {
  if (!offset) {
    return drawing;
  }
  const next = { ...drawing };
  for (const key of PRICE_KEYS) {
    if (typeof next[key] === 'number') {
      next[key] = next[key]! + offset;
    }
  }
  if (next.pathPoints) {
    next.pathPoints = next.pathPoints.map((point) => ({
      ...point,
      price: point.price + offset,
    }));
  }

  return next;
}

export function brokerDrawingPrices(
  edited: DrawingLine,
  original: DrawingLine,
  offset: number,
): DrawingLine {
  if (!offset) {
    return edited;
  }
  const next = { ...edited };
  for (const key of PRICE_KEYS) {
    const value = edited[key];
    const before = original[key];
    if (typeof value === 'number') {
      next[key] =
        typeof before === 'number' && value === before + offset ? before : value - offset;
    }
  }
  if (next.pathPoints) {
    next.pathPoints = next.pathPoints.map((point, index) => {
      const before = original.pathPoints?.[index];

      return {
        ...point,
        price:
          before && point.price === before.price + offset
            ? before.price
            : point.price - offset,
      };
    });
  }

  return next;
}
