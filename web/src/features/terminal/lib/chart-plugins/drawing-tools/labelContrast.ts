/**
 * Text colour for labels painted on a drawing's own colour (price/time axis
 * tags, level tags). Labels keep their white text unless the background is so
 * light that white is unreadable (white, pale grey, light yellow…), where they
 * switch to dark text. Mid tones such as amber or cyan keep white on purpose.
 */

const DARK_TEXT = '#131722';
/** White-on-background contrast below this ratio is treated as unreadable. */
const MIN_WHITE_CONTRAST = 1.6;
/** Translucent fills mostly show the axis/pane behind them: leave them alone. */
const MIN_OPAQUE_ALPHA = 0.6;

function parseColor(color: string): [number, number, number, number] | null {
  const value = color.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(value)?.[1];
  if (hex) {
    const full =
      hex.length <= 4
        ? hex
            .split('')
            .map((character) => character.repeat(2))
            .join('')
        : hex;
    const channel = (index: number) => parseInt(full.slice(index, index + 2), 16);

    return [channel(0), channel(2), channel(4), full.length === 8 ? channel(6) / 255 : 1];
  }
  const rgb = /^rgba?\(([^)]+)\)$/.exec(value)?.[1];
  if (!rgb) {
    return null;
  }
  const parts = rgb
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map(Number);
  if (parts.length < 3 || parts.slice(0, 3).some((part) => !Number.isFinite(part))) {
    return null;
  }
  const alpha = parts[3];

  return [parts[0]!, parts[1]!, parts[2]!, Number.isFinite(alpha) ? alpha! : 1];
}

function luminance(r: number, g: number, b: number): number {
  const [lr, lg, lb] = [r, g, b].map((channel) => {
    const value = channel / 255;

    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });

  return 0.2126 * lr! + 0.7152 * lg! + 0.0722 * lb!;
}

/** White unless `background` is too light for it; then a dark text colour. */
export function labelTextColor(background: string, text = '#ffffff'): string {
  const parsed = parseColor(background);
  if (!parsed || parsed[3] < MIN_OPAQUE_ALPHA) {
    return text;
  }
  const whiteContrast = 1.05 / (luminance(parsed[0], parsed[1], parsed[2]) + 0.05);

  return whiteContrast < MIN_WHITE_CONTRAST ? DARK_TEXT : text;
}
