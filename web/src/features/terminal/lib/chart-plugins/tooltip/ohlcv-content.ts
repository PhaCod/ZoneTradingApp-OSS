export interface OhlcvValues {
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  /** Line/area value when the series has no OHLC. */
  value?: number;
  volume?: number;
}

/** Compact volume (1.25K, 3.4M); integers below 1000 print as-is. */
export function formatCompactVolume(volume: number): string {
  if (!Number.isFinite(volume)) {
    return '';
  }
  const abs = Math.abs(volume);
  const units: Array<[number, string]> = [
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K'],
  ];
  for (const [size, suffix] of units) {
    if (abs >= size) {
      return `${Number((volume / size).toFixed(2))}${suffix}`;
    }
  }

  return Number.isInteger(volume) ? String(volume) : String(Number(volume.toFixed(2)));
}

function finite(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Text of the OHLCV tooltip: a headline close (or value) and a detail line with
 * O/H/L and volume. Price text always comes from the symbol-aware formatter.
 */
export function ohlcvTooltipContent(
  values: OhlcvValues,
  formatPrice: (price: number) => string,
): { price: string; details: string } {
  const headline = finite(values.close) ? values.close : values.value;
  const parts: string[] = [];
  if (finite(values.open) && finite(values.high) && finite(values.low)) {
    parts.push(
      `O ${formatPrice(values.open)}`,
      `H ${formatPrice(values.high)}`,
      `L ${formatPrice(values.low)}`,
    );
  }
  if (finite(values.volume)) {
    parts.push(`V ${formatCompactVolume(values.volume)}`);
  }

  return {
    price: finite(headline) ? formatPrice(headline) : '',
    details: parts.join('  '),
  };
}

/** Signed price distance and percent for the delta tooltip. */
export function formatSignedDelta(
  change: number,
  basePrice: number,
  formatDistance: (distance: number) => string,
): { delta: string; percent: string } {
  const sign = change > 0 ? '+' : change < 0 ? '−' : '';
  const pct = basePrice === 0 ? 0 : (100 * change) / basePrice;
  const pctSign = pct > 0 ? '+' : pct < 0 ? '−' : '';

  return {
    delta: `${sign}${formatDistance(Math.abs(change))}`,
    percent: `${pctSign}${Math.abs(pct).toFixed(2)}%`,
  };
}
