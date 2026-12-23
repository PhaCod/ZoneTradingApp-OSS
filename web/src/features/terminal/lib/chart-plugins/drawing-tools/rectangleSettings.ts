import type { DrawingLine, DrawingLineStyle } from '../../../pages/trading/constants.ts';

export interface RectangleSettings {
  version: 1;
  showFill: boolean;
  showBorder: boolean;
  fillStyle: 'solid' | 'gradient';
  fillColor2: string;
  cornerRadius: number;
  showCenterLine: boolean;
  centerLineColor: string;
  centerLineWidth: number;
  centerLineStyle: DrawingLineStyle;
  textPlacement: 'inside' | 'above' | 'below';
  textVertical: 'top' | 'middle' | 'bottom';
  textPadding: number;
  wrapText: boolean;
  autoFitText: boolean;
  clipText: boolean;
  textBackgroundOpacity: number;
}
const n = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, value))
    : fallback;
const color = (value: unknown, fallback: string) =>
  typeof value === 'string' && /^#[\da-f]{6}([\da-f]{2})?$/i.test(value)
    ? value
    : fallback;
export function getRectangleSettings(d: DrawingLine): RectangleSettings {
  const s = d.rectangleSettings ?? ({} as Partial<RectangleSettings>);

  return {
    version: 1,
    showFill: s.showFill !== false,
    showBorder: s.showBorder !== false,
    fillStyle: s.fillStyle === 'gradient' ? 'gradient' : 'solid',
    fillColor2: color(s.fillColor2, '#ffffff'),
    cornerRadius: n(s.cornerRadius, 0, 0, 100),
    showCenterLine: s.showCenterLine === true,
    centerLineColor: color(s.centerLineColor, d.color),
    centerLineWidth: n(s.centerLineWidth, 1, 0.1, 10),
    centerLineStyle: ['solid', 'dashed', 'dotted', 'dash-dot'].includes(
      s.centerLineStyle ?? '',
    )
      ? s.centerLineStyle!
      : 'dashed',
    textPlacement:
      s.textPlacement === 'above' || s.textPlacement === 'below'
        ? s.textPlacement
        : 'inside',
    textVertical:
      s.textVertical === 'top' || s.textVertical === 'bottom' ? s.textVertical : 'middle',
    textPadding: n(s.textPadding, 8, 0, 100),
    wrapText: s.wrapText !== false,
    autoFitText: s.autoFitText === true,
    clipText: s.clipText !== false,
    textBackgroundOpacity: n(s.textBackgroundOpacity, 0.9, 0, 1),
  };
}
export const RECTANGLE_PRESETS = [
  { id: 'zone', label: 'Price zone', color: '#2962ff', fill: '#2962ff', opacity: 0.14 },
  { id: 'demand', label: 'Demand', color: '#089981', fill: '#089981', opacity: 0.18 },
  { id: 'supply', label: 'Supply', color: '#f23645', fill: '#f23645', opacity: 0.18 },
  {
    id: 'highlight',
    label: 'Highlight',
    color: '#f9a825',
    fill: '#ffeb3b',
    opacity: 0.3,
  },
  { id: 'outline', label: 'Outline', color: '#787b86', fill: '#787b86', opacity: 0 },
  { id: 'note', label: 'Note card', color: '#2962ff', fill: '#131722', opacity: 0.94 },
] as const;
export function rectanglePreset(id: string, d: DrawingLine): Partial<DrawingLine> {
  const p = RECTANGLE_PRESETS.find((preset) => preset.id === id) ?? RECTANGLE_PRESETS[0];

  return {
    color: p.color,
    fillColor: p.fill,
    fillOpacity: p.opacity,
    width: 1,
    lineStyle: 'solid',
    opacity: 1,
    textColor: id === 'note' ? '#ffffff' : p.color,
    fontSize: id === 'note' ? 14 : 12,
    textAlign: 'center',
    textBg: false,
    textBorder: false,
    rectangleSettings: {
      ...getRectangleSettings(d),
      showFill: id !== 'outline',
      showBorder: true,
      fillStyle: 'solid',
      cornerRadius: id === 'note' ? 8 : 0,
      showCenterLine: false,
    },
  };
}

/** Wrap at words, splitting a word only when it cannot fit by itself. */
export function rectangleTextLines(
  text: string,
  maxWidth: number,
  measure: (text: string) => number,
  wrap: boolean,
): string[] {
  const result: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    if (!wrap || maxWidth <= 0 || measure(paragraph) <= maxWidth) {
      result.push(paragraph);
      continue;
    }
    let line = '';
    for (const word of paragraph.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (measure(next) <= maxWidth) {
        line = next;
        continue;
      }
      if (line) {
        result.push(line);
        line = '';
      }
      for (const character of word) {
        if (line && measure(line + character) > maxWidth) {
          result.push(line);
          line = '';
        }
        line += character;
      }
    }
    result.push(line);
  }

  return result;
}
