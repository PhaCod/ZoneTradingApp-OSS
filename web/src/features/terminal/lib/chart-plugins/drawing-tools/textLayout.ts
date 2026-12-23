import type { DrawingLine } from '../../../pages/trading/constants.ts';
import { TEXT_OPTIONS } from './extra-tools/settings/builtin.settings.ts';

/** The application font; drawings saved with a family keep it. */
export const TEXT_FONT_FAMILY = "'Inter Variable', Inter, system-ui, sans-serif";
export const TEXT_LINE_HEIGHT = 1.3;
export const TEXT_DEFAULT_SIZE = 14;
export const TEXT_DEFAULT_PADDING = 4;

type Measure = (text: string) => number;

export interface TextLayout {
  /** Box top-left and size in media (CSS) pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  padding: number;
  fontSize: number;
  lineHeight: number;
  lines: string[];
  align: 'left' | 'center' | 'right';
}

export function textFontFamily(d: Pick<DrawingLine, 'fontFamily'>): string {
  return d.fontFamily ?? TEXT_FONT_FAMILY;
}

export function textFont(
  d: Pick<DrawingLine, 'bold' | 'italic' | 'fontFamily'>,
  sizePx: number,
): string {
  const style = d.italic ? 'italic ' : '';
  const weight = d.bold ? '600 ' : '';

  return `${style}${weight}${Math.round(sizePx * 100) / 100}px ${textFontFamily(d)}`;
}

let measuring: CanvasRenderingContext2D | null | undefined;

/** Text widths for hit-testing and the inline editor (canvas when available). */
export function textMeasure(font: string, fontSize: number): Measure {
  if (measuring === undefined) {
    try {
      measuring =
        typeof document === 'undefined'
          ? null
          : document.createElement('canvas').getContext('2d');
    } catch {
      measuring = null;
    }
  }
  const context = measuring;
  if (!context) {
    return (text) => text.length * fontSize * 0.6;
  }

  return (text) => {
    context.font = font;

    return context.measureText(text).width;
  };
}

/** Greedy word wrap of each paragraph to `maxWidth`. */
export function wrapTextLines(
  ctx: Pick<CanvasRenderingContext2D, 'measureText'>,
  paragraphs: readonly string[],
  maxWidth: number,
): string[] {
  return wrapWith((text) => ctx.measureText(text).width, paragraphs, maxWidth);
}

function wrapWith(measure: Measure, paragraphs: readonly string[], maxWidth: number) {
  const out: string[] = [];
  for (const paragraph of paragraphs) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) {
      out.push('');
      continue;
    }
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (line && measure(next) > maxWidth) {
        out.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    out.push(line);
  }

  return out;
}

/**
 * Box of a `text` drawing anchored at (`x`, `y`). New drawings anchor at their
 * top-left corner; older ones keep the centred box they were saved with.
 */
export function layoutDrawingText(
  d: DrawingLine,
  x: number,
  y: number,
  measure?: Measure,
): TextLayout {
  const fontSize = d.fontSize ?? TEXT_DEFAULT_SIZE;
  const options = TEXT_OPTIONS.read(d);
  const width = measure ?? textMeasure(textFont(d, fontSize), fontSize);
  const paragraphs = (d.text ?? 'Text').split('\n');
  const lines = options.wordWrap
    ? wrapWith(width, paragraphs, options.maxWidth)
    : paragraphs;
  const padding = d.noteSettings?.padding ?? TEXT_DEFAULT_PADDING;
  const lineHeight = fontSize * TEXT_LINE_HEIGHT;
  const boxWidth = Math.max(fontSize * 0.5, ...lines.map(width)) + padding * 2;
  const boxHeight = Math.max(1, lines.length) * lineHeight + padding * 2;
  const left =
    options.horizontalAnchor === 'left'
      ? x
      : options.horizontalAnchor === 'right'
        ? x - boxWidth
        : x - boxWidth / 2;
  const top =
    options.verticalAlign === 'top'
      ? y
      : options.verticalAlign === 'bottom'
        ? y - boxHeight
        : y - boxHeight / 2;

  return {
    x: left,
    y: top,
    width: boxWidth,
    height: boxHeight,
    padding,
    fontSize,
    lineHeight,
    lines,
    align: d.textAlign ?? (options.horizontalAnchor === 'center' ? 'center' : 'left'),
  };
}
