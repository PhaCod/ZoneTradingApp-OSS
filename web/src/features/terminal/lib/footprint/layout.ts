/** Two footprint layouts: price-level pairs and compact delta columns. */
export function footprintLayout(spacing: number, paneWidth: number) {
  const delta = spacing < 68 || paneWidth < 520;

  return {
    mode: delta ? ('delta' as const) : ('bid-ask' as const),
    delta,
    fontSize: delta ? Math.max(8, Math.min(11, (spacing - 6) / 3.8)) : 11,
  };
}
export type FootprintMode = 'auto' | 'bid-ask' | 'delta';
export type FootprintRenderMode = 'bid-ask' | 'delta' | 'window';
/** Minimum column width for bid × ask pairs; narrower forced pairs aggregate to delta. */
export const FOOTPRINT_PAIR_SPACING = 68;
/** Below this column width cell numbers are unreadable: the chart draws normal
 * candles and shows the hovered candle's footprint in a floating window. */
export const FOOTPRINT_WINDOW_SPACING = 20;

/** Zoom ladder: wide bid × ask, medium delta, narrowest window view. */
export function footprintRenderMode(
  mode: FootprintMode,
  spacing: number,
  paneWidth: number,
): FootprintRenderMode {
  if (spacing < FOOTPRINT_WINDOW_SPACING) {
    return 'window';
  }
  if (mode === 'delta') {
    return 'delta';
  }
  if (mode === 'bid-ask') {
    return spacing >= FOOTPRINT_PAIR_SPACING ? 'bid-ask' : 'delta';
  }

  return footprintLayout(spacing, paneWidth).mode;
}
