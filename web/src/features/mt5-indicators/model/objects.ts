import type { BridgeObject } from './api.ts';
import { ARROW_OBJECTS, wingdings } from './glyphs.ts';
import { bgrToHex } from './setFile.ts';

/** ENUM_OBJECT values. */
export const OBJ = {
  VLINE: 0,
  HLINE: 1,
  TREND: 2,
  TRENDBYANGLE: 3,
  CHANNEL: 5,
  FIBO: 12,
  ELLIOTWAVE5: 18,
  ELLIOTWAVE3: 19,
  RECTANGLE: 20,
  TRIANGLE: 21,
  ARROW_LEFT_PRICE: 29,
  ARROW_RIGHT_PRICE: 30,
  ARROW: 100,
  TEXT: 101,
  LABEL: 102,
  BUTTON: 103,
  BITMAP_LABEL: 106,
  EDIT: 107,
  ARROWED_LINE: 108,
  RECTANGLE_LABEL: 110,
} as const;

/** Objects placed in pixels from a chart corner (drawn as a DOM layer). */
export const SCREEN_TYPES: ReadonlySet<number> = new Set([
  OBJ.LABEL,
  OBJ.BUTTON,
  OBJ.BITMAP_LABEL,
  OBJ.EDIT,
  OBJ.RECTANGLE_LABEL,
]);

const STYLES = ['solid', 'dashed', 'dotted', 'dashed', 'dashed'];

export function lineStyle(style: number | undefined): string {
  return STYLES[style ?? 0] ?? 'solid';
}

export function objectColor(value: number | undefined, alpha = 1): string | null {
  const hex = bgrToHex(value);
  if (!hex || alpha >= 1) {
    return hex;
  }

  return `${hex}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, '0')}`;
}

/** MT5 point sizes are typographic points; the chart draws pixels. */
const textSize = (points: number | undefined) => Math.round((points || 9) * 1.33);

type Context = {
  /** Two consecutive bar times (ms) for drawings without a time (HLINE). */
  barTimes: [number, number];
  digits: number;
  /** User text size (1 = the indicator's own sizes). */
  textScale?: number;
};

export type Mt5Drawings = {
  lines: Record<string, unknown>[];
  boxes: Record<string, unknown>[];
  labels: Record<string, unknown>[];
  polylines: Record<string, unknown>[];
};

export function emptyDrawings(): Mt5Drawings {
  return { lines: [], boxes: [], labels: [], polylines: [] };
}

const ms = (seconds: number) => seconds * 1000;

function point(object: BridgeObject, index: number): [number, number] | null {
  const value = object.p?.[index];

  return value && value[0] > 0 && value[1] !== null ? [ms(value[0]), value[1]] : null;
}

function extend(object: BridgeObject): string {
  return object.rl && object.rr
    ? 'both'
    : object.rr
      ? 'right'
      : object.rl
        ? 'left'
        : 'none';
}

function label(
  x: number,
  y: number,
  text: string,
  color: string | null,
  size: number,
  style = 'none',
) {
  return {
    x,
    y,
    text,
    xloc: 'bar_time',
    yloc: 'price',
    color: style === 'none' ? null : color,
    style,
    textcolor: style === 'none' ? color : '#ffffff',
    size,
    textalign: 'center',
  };
}

/**
 * Chart objects of one window as Pine drawings (which the Pine renderers paint).
 * `skip` holds objects already shown another way (trade plans).
 */
export function convertObjects(
  objects: readonly BridgeObject[],
  window: number,
  context: Context,
  skip: ReadonlySet<string>,
): Mt5Drawings {
  const result = emptyDrawings();
  const px = (size: number) => Math.max(6, Math.round(size * (context.textScale ?? 1)));
  let id = 0;
  const line = (
    a: [number, number],
    b: [number, number],
    object: BridgeObject,
    extra: Partial<{ extend: string; style: string; color: string | null }> = {},
  ) =>
    result.lines.push({
      id: id++,
      x1: a[0],
      y1: a[1],
      x2: b[0],
      y2: b[1],
      xloc: 'bar_time',
      extend: extra.extend ?? extend(object),
      color: extra.color === undefined ? objectColor(object.c) : extra.color,
      style: extra.style ?? lineStyle(object.s),
      width: Math.max(1, object.wd || 1),
    });
  const sorted = [...objects].sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
  for (const object of sorted) {
    if (object.w !== window || skip.has(object.n) || SCREEN_TYPES.has(object.t)) {
      continue;
    }
    const color = objectColor(object.c);
    const a = point(object, 0);
    const b = point(object, 1);
    const c = point(object, 2);
    switch (object.t) {
      case OBJ.HLINE: {
        const price = object.p?.[0]?.[1];
        if (price !== null && price !== undefined) {
          line([context.barTimes[0], price], [context.barTimes[1], price], object, {
            extend: 'both',
          });
        }
        break;
      }
      case OBJ.VLINE: {
        const time = object.p?.[0]?.[0];
        if (time) {
          line([ms(time), 0], [ms(time), 1], object, { extend: 'both' });
        }
        break;
      }
      case OBJ.TREND:
      case OBJ.TRENDBYANGLE:
      case OBJ.ARROWED_LINE:
        if (a && b) {
          line(
            a,
            b,
            object,
            object.t === OBJ.ARROWED_LINE ? { style: 'arrow_right' } : {},
          );
        }
        break;
      case OBJ.CHANNEL:
        if (a && b && c) {
          const slope = b[0] === a[0] ? 0 : (b[1] - a[1]) / (b[0] - a[0]);
          const shift = c[1] - (a[1] + slope * (c[0] - a[0]));
          line(a, b, object);
          line([a[0], a[1] + shift], [b[0], b[1] + shift], object);
        }
        break;
      case OBJ.FIBO:
        if (a && b) {
          const left = Math.min(a[0], b[0]);
          const right = Math.max(a[0], b[0]);
          for (const [value, levelColor, style, width, text] of object.lv ?? []) {
            if (value === null) {
              continue;
            }
            const price = b[1] + (a[1] - b[1]) * value;
            const stroke = objectColor(levelColor) ?? color;
            result.lines.push({
              id: id++,
              x1: left,
              y1: price,
              x2: right,
              y2: price,
              xloc: 'bar_time',
              extend: object.rr ? 'right' : 'none',
              color: stroke,
              style: lineStyle(style),
              width: Math.max(1, width || 1),
            });
            const caption = (text || `${(value * 100).toFixed(1)}`)
              .replace('%$', price.toFixed(context.digits))
              .replace('%', '');
            result.labels.push({
              ...label(left, price, caption, stroke, px(10)),
              textalign: 'right',
            });
          }
        }
        break;
      case OBJ.RECTANGLE:
        if (a && b) {
          const filled = !!object.f;
          result.boxes.push({
            left: Math.min(a[0], b[0]),
            right: Math.max(a[0], b[0]),
            top: Math.max(a[1], b[1]),
            bottom: Math.min(a[1], b[1]),
            xloc: 'bar_time',
            extend: 'none',
            bordercolor: color,
            borderwidth: Math.max(1, object.wd || 1),
            borderstyle: lineStyle(object.s),
            // MT5 fills behind the candles; a translucent fill keeps them visible.
            bgcolor: filled ? objectColor(object.c, 0.28) : null,
            text: '',
            textcolor: null,
            textsize: 'auto',
            halign: 'center',
            valign: 'center',
            fontfamily: 'default',
            formatting: 'none',
            wrap: 'none',
          });
        }
        break;
      case OBJ.TRIANGLE:
      case OBJ.ELLIOTWAVE3:
      case OBJ.ELLIOTWAVE5: {
        const points = (object.p ?? [])
          .filter((item) => item[0] > 0 && item[1] !== null)
          .map(([time, price]) => ({ index: null, time: ms(time), price }));
        if (points.length >= 2) {
          const triangle = object.t === OBJ.TRIANGLE;
          result.polylines.push({
            points,
            curved: false,
            closed: triangle,
            xloc: 'bar_time',
            color,
            fill: triangle && object.f ? objectColor(object.c, 0.28) : null,
            style: lineStyle(object.s),
            width: Math.max(1, object.wd || 1),
          });
        }
        break;
      }
      case OBJ.TEXT:
        if (a && object.tx) {
          result.labels.push(
            label(a[0], a[1], object.tx, color, px(textSize(object.fs))),
          );
        }
        break;
      case OBJ.ARROW_LEFT_PRICE:
      case OBJ.ARROW_RIGHT_PRICE:
        if (a) {
          result.labels.push(
            label(
              a[0],
              a[1],
              a[1].toFixed(context.digits),
              color,
              px(10),
              object.t === OBJ.ARROW_LEFT_PRICE ? 'label_right' : 'label_left',
            ),
          );
        }
        break;
      default:
        if (a && (object.t === OBJ.ARROW || ARROW_OBJECTS[object.t])) {
          const glyph =
            object.t === OBJ.ARROW ? wingdings(object.ac) : ARROW_OBJECTS[object.t]!;
          result.labels.push(
            label(a[0], a[1], glyph, color, px(8 + Math.max(1, object.wd || 1) * 3)),
          );
        }
    }
  }

  return result;
}
