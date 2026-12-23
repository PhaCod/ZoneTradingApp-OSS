import type { PineColorSeries } from '../runtime/types.ts';

/** True when bar `index` of `length` exported bars is inside a `show_last` window. */
export function withinShowLast(
  index: number,
  length: number,
  showLast: number | undefined,
): boolean {
  return !showLast || showLast <= 0 || index >= length - showLast;
}

/**
 * bgcolor()/barcolor() colours as TradingView paints them: shifted by `offset` bars
 * (negative moves them into the past) and limited to the last `show_last` bars. Colours
 * shifted beyond the loaded bars are dropped.
 */
export function placedColors(
  series: PineColorSeries,
  length: number,
): (string | null)[] | null {
  const colors = series.colors;
  if (!colors) {
    return null;
  }
  const offset = series.offset ?? 0;
  if (!offset && !series.showLast) {
    return colors;
  }
  const placed: (string | null)[] = new Array(length).fill(null);
  colors.forEach((color, index) => {
    const target = index + offset;
    if (
      color &&
      target >= 0 &&
      target < length &&
      withinShowLast(target, length, series.showLast)
    ) {
      placed[target] = color;
    }
  });

  return placed;
}
