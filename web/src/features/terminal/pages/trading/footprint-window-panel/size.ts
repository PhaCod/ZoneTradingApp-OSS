export const FOOTPRINT_WINDOW_COLUMN = 54;
export const FOOTPRINT_WINDOW_ROW = 16;
export const FOOTPRINT_WINDOW_HEADER = 24;
/** Leading price-label column. */
export const FOOTPRINT_WINDOW_PRICE = 60;

/** Cell metrics at `scale` (1 = 100%, the windowScale setting / 100). */
export function footprintWindowMetrics(scale = 1) {
  const k = Number.isFinite(scale) && scale > 0 ? scale : 1;

  return {
    column: Math.round(FOOTPRINT_WINDOW_COLUMN * k),
    row: Math.round(FOOTPRINT_WINDOW_ROW * k),
    header: Math.round(FOOTPRINT_WINDOW_HEADER * k),
    price: Math.round(FOOTPRINT_WINDOW_PRICE * k),
    scale: k,
  };
}

/** Pixel size of a panel with `columns` candles and `rows` price levels. */
export function footprintWindowSize(columns: number, rows: number, scale = 1) {
  const m = footprintWindowMetrics(scale);

  return {
    width: m.price + columns * m.column + 2,
    height: m.header + rows * m.row + 2,
  };
}
