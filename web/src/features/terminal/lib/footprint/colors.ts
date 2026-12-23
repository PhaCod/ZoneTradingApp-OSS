export type FootprintRgb = { r: number; g: number; b: number; a: number };
const black: FootprintRgb = { r: 0, g: 0, b: 0, a: 1 };
const white: FootprintRgb = { r: 255, g: 255, b: 255, a: 1 };
const parsedColors = new Map<string, FootprintRgb | null>();
const textColors = new Map<string, string>();

function parse(value: string): FootprintRgb | null {
  if (parsedColors.has(value)) {
    return parsedColors.get(value)!;
  }
  const result = parseColor(value);
  if (parsedColors.size >= 128) {
    parsedColors.clear();
  }
  parsedColors.set(value, result);

  return result;
}

function parseColor(value: string): FootprintRgb | null {
  if (value === 'white') {
    return white;
  }
  if (value === 'black') {
    return black;
  }
  if (value === 'transparent') {
    return { ...black, a: 0 };
  }
  const hex = /^#([a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i.exec(value)?.[1];
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join('') : hex;

    return {
      r: parseInt(full.slice(0, 2), 16),
      g: parseInt(full.slice(2, 4), 16),
      b: parseInt(full.slice(4, 6), 16),
      a: full.length === 8 ? parseInt(full.slice(6, 8), 16) / 255 : 1,
    };
  }
  const rgb = /^rgba?\(([^)]+)\)$/
    .exec(value)?.[1]
    ?.split(/[,\s/]+/)
    .filter(Boolean)
    .map(Number);

  return rgb && rgb.length >= 3 && rgb.every(Number.isFinite)
    ? { r: rgb[0]!, g: rgb[1]!, b: rgb[2]!, a: rgb[3] ?? 1 }
    : null;
}

function blend(front: FootprintRgb, back: FootprintRgb, opacity = 1): FootprintRgb {
  const alpha = Math.max(0, Math.min(1, front.a * opacity));

  return {
    r: front.r * alpha + back.r * (1 - alpha),
    g: front.g * alpha + back.g * (1 - alpha),
    b: front.b * alpha + back.b * (1 - alpha),
    a: 1,
  };
}

function luminance(color: FootprintRgb) {
  const linear = (v: number) => {
    const c = Math.max(0, Math.min(255, v)) / 255;

    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };

  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}

function css(color: FootprintRgb) {
  return `#${[color.r, color.g, color.b]
    .map((n) =>
      Math.round(Math.max(0, Math.min(255, n)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

export function footprintBackground(background: string, dark: boolean): FootprintRgb {
  const fallback = dark ? { r: 11, g: 14, b: 20, a: 1 } : white;

  return blend(parse(background) ?? fallback, fallback);
}
export function footprintCellBackground(
  fill: string,
  opacity: number,
  background: FootprintRgb,
) {
  return blend(parse(fill) ?? background, background, opacity);
}
export function footprintContrast(foreground: string, background: FootprintRgb): number {
  const a = luminance(blend(parse(foreground) ?? black, background));
  const b = luminance(background);

  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
/** Preserve readable user colors; otherwise adjust their tone, not candle fills.
 * Evaluate against the composited cell rather than the theme or plain chart.
 */
export function footprintTextColor(preferred: string, background: FootprintRgb): string {
  const key = `${preferred}:${background.r}:${background.g}:${background.b}:${background.a}`;
  const cached = textColors.get(key);
  if (cached) {
    return cached;
  }
  const color = resolveTextColor(preferred, background);
  if (textColors.size >= 1024) {
    textColors.clear();
  }
  textColors.set(key, color);

  return color;
}

function resolveTextColor(preferred: string, background: FootprintRgb): string {
  if (parse(preferred) && footprintContrast(preferred, background) >= 4.5) {
    return preferred;
  }
  const original = parse(preferred) ?? black;
  const candidates = [
    css(blend({ ...original, a: 0.35 }, black)),
    css(blend({ ...original, a: 0.35 }, white)),
    '#17212f',
    '#f3f6fb',
  ];

  return (
    candidates.find((color) => footprintContrast(color, background) >= 4.5) ??
    (footprintContrast('#000000', background) > footprintContrast('#ffffff', background)
      ? '#000000'
      : '#ffffff')
  );
}

/** Buy/sell hue for footprint numbers, bars and markers. Saturated candle colors
 * are kept; monochrome candles (white/black, grey) fall back to teal/red so buy and
 * sell stay distinguishable in both themes, as in the reference footprint. */
export function footprintSignColor(preferred: string, positive: boolean): string {
  const parsed = parse(preferred);
  const saturated =
    parsed &&
    parsed.a > 0 &&
    Math.max(parsed.r, parsed.g, parsed.b) - Math.min(parsed.r, parsed.g, parsed.b) >= 30;

  return saturated ? preferred : positive ? '#26a69a' : '#ef5350';
}

/** Monochrome candles keep their colors; bubbles get a distinct buy/sell hue.
 * Check the actual translucent fill, including on a matching chart background.
 */
export function footprintBubbleColor(
  preferred: string,
  positive: boolean,
  background: FootprintRgb,
  alpha = 0.55,
): string {
  const parsed = parse(preferred);
  const saturated =
    parsed &&
    Math.max(parsed.r, parsed.g, parsed.b) - Math.min(parsed.r, parsed.g, parsed.b) >= 30;
  const base = {
    ...(saturated ? parsed : parse(positive ? '#2196f3' : '#ef5350'))!,
    a: 1,
  };
  const contrast = (color: FootprintRgb) =>
    footprintContrast(css(blend(color, background, alpha)), background);
  if (contrast(base) >= 1.6) {
    return css(base);
  }
  const target = contrast(black) > contrast(white) ? black : white;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 12; i++) {
    const amount = (low + high) / 2;
    const candidate = blend({ ...target, a: amount }, base);
    if (contrast(candidate) >= 1.6) {
      high = amount;
    } else {
      low = amount;
    }
  }

  return css(blend({ ...target, a: high }, base));
}
