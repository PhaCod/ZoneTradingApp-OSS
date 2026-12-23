import type {
  DrawingLine,
  DrawingTool,
  ExtraDrawingType,
} from '../../../pages/trading/constants.ts';
import type {
  Anchors,
  ExtraGeometry,
  ExtraToolSpec,
  GeoCtx,
  GeoText,
} from './extra-tools/common.ts';
import { FIB_TOOLS } from './extra-tools/fib.ts';
import { GANN_PITCHFORK_TOOLS } from './extra-tools/gann-pitchfork.ts';
import { LINES_RANGES_TOOLS } from './extra-tools/lines-ranges.ts';
import { SHAPES_ANNOTATIONS_TOOLS } from './extra-tools/shapes-annotations.ts';
import { VOLUME_TOOLS } from './extra-tools/volume.ts';

export type {
  Anchors,
  ExtraGeometry,
  ExtraToolSpec,
  GeoCandle,
  GeoCtx,
  GeoFill,
  GeoHandle,
  GeoStroke,
  GeoText,
} from './extra-tools/common.ts';

/**
 * Registry of geometry-defined drawing tools. Geometry lives in one module per
 * tool group under ./extra-tools (each exporting its spec slice); per-tool
 * options and dialog schemas live in ./extra-tools/settings. This file only
 * assembles the registry and the helpers shared by the manager, resolver,
 * renderer and hit-testing.
 */

export const EXTRA_TOOLS: Record<ExtraDrawingType, ExtraToolSpec> = {
  ...LINES_RANGES_TOOLS,
  ...GANN_PITCHFORK_TOOLS,
  ...FIB_TOOLS,
  ...VOLUME_TOOLS,
  ...SHAPES_ANNOTATIONS_TOOLS,
};

export const isExtraType = (type: string): type is ExtraDrawingType =>
  type in EXTRA_TOOLS;

export const extraPointCount = (tool: DrawingTool): number | undefined =>
  isExtraType(tool) ? EXTRA_TOOLS[tool].points : undefined;

export const extraSupportsFill = (type: string) =>
  isExtraType(type) && EXTRA_TOOLS[type].fill != null;

export const extraSupportsText = (type: string) =>
  isExtraType(type) && EXTRA_TOOLS[type].text != null;

/** New stored drawing for a geometry tool from up to three placement points. */
export function buildExtraDrawing(
  type: ExtraDrawingType,
  base: { id: string; createdTf: string },
  p1: { time: number; price: number },
  p2: { time: number; price: number },
  p3?: { time: number; price: number },
): DrawingLine {
  const spec = EXTRA_TOOLS[type];
  const drawing: DrawingLine = {
    ...base,
    type,
    color: spec.color,
    width: 1.5,
    price: p1.price,
    time: p1.time,
    ...(spec.points > 1 ? { price2: p2.price, time2: p2.time } : {}),
    ...(spec.points > 2 ? { price3: (p3 ?? p2).price, time3: (p3 ?? p2).time } : {}),
    ...(spec.fill != null ? { fillOpacity: spec.fill } : {}),
    ...(spec.text ? { text: spec.text } : {}),
    ...spec.defaults,
  };

  return drawing;
}

export function extraGeometry(
  d: DrawingLine,
  anchors: Anchors,
  g: GeoCtx,
): ExtraGeometry | undefined {
  if (!isExtraType(d.type)) {
    return undefined;
  }

  return EXTRA_TOOLS[d.type].geometry(anchors, d, g) ?? undefined;
}

/** Approximate text box used by both the renderer and hit-testing. */
export function textBox(text: GeoText): { x: number; y: number; w: number; h: number } {
  const size = text.size ?? 11;
  const lines = text.text.split('\n');
  const width = Math.max(...lines.map((line) => line.length)) * size * 0.58;
  const pad = text.box ? 5 : 0;
  const w = width + pad * 2;
  const hgt = lines.length * size * 1.35 + pad * 2;
  const x =
    text.align === 'center'
      ? text.x - w / 2
      : text.align === 'right'
        ? text.x - w
        : text.x;
  const y =
    text.baseline === 'top'
      ? text.y
      : text.baseline === 'bottom'
        ? text.y - hgt
        : text.y - hgt / 2;

  return { x, y, w, h: hgt };
}
