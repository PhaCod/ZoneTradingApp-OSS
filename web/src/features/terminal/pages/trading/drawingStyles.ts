import { readTraderPrefs, writeTraderPrefs } from '../../hooks/useTraderPreferences.ts';
import {
  drawingTimeframes,
  drawingVisibilityPatch,
} from '../../lib/chart-plugins/drawing-tools/drawingVisibility.ts';
import { getFibSettings } from '../../lib/chart-plugins/drawing-tools/fibonacci.ts';
import { getPositionSettings } from '../../lib/chart-plugins/drawing-tools/positionSettings.ts';
import { getRectangleSettings } from '../../lib/chart-plugins/drawing-tools/rectangleSettings.ts';
import { api } from '../../services/api.ts';
import { useAuthStore } from '../../services/store/store.tsx';
import { toast } from '../../services/toast.ts';
import { hasCloudSession, markAccountSyncPending } from '../../services/userSync.ts';
import type { DrawingLine, DrawingType } from './constants.ts';

// Per-user, persisted last-used appearances (new drawings inherit the latest
// edited look for their type) and named style templates.

export type StylePatch = Partial<
  Pick<
    DrawingLine,
    | 'color'
    | 'width'
    | 'lineStyle'
    | 'showPatternLabels'
    | 'showNeckline'
    | 'fillColor'
    | 'fillOpacity'
    | 'arrowStart'
    | 'arrowEnd'
    | 'fontSize'
    | 'textColor'
    | 'textAlign'
    | 'textPosition'
    | 'textAlongLine'
    | 'textOffsetX'
    | 'textOffsetY'
    | 'fontFamily'
    | 'bold'
    | 'italic'
    | 'underline'
    | 'textBg'
    | 'textBgColor'
    | 'textBorder'
    | 'textBorderColor'
    | 'opacity'
    | 'extendFromCurrent'
    | 'extendBars'
    | 'fibLevels'
    | 'fibSettings'
    | 'positionSettings'
    | 'rectangleSettings'
    | 'profitColor'
    | 'lossColor'
    | 'positionFillOpacity'
    | 'showPositionPrices'
    | 'showPositionStats'
    | 'showPositionPriceLine'
    | 'positionPriceLineColor'
    | 'positionPriceLineStyle'
    | 'measure'
    | 'measureSettings'
    | 'noteSettings'
    | 'toolOptions'
  >
>;

// Named templates include annotation content; automatic appearance defaults
// continue to use StylePatch so a newly drawn tool gets its own note.
export type DrawingTemplateStyle = StylePatch &
  Pick<Partial<DrawingLine>, 'text' | 'visibleTimeframes'>;

export interface DrawingTemplate {
  name: string;
  type?: DrawingType;
  style: DrawingTemplateStyle;
}

export const DRAWING_STYLES_EVENT = 'drawing-styles-updated';
const DEFAULTS_KEY = 'drawingDefaults';
const TEMPLATES_KEY = 'drawingTemplates';

function userId(): string | undefined {
  return useAuthStore.getState().user?.id;
}

function parse<T>(raw: string | undefined, fallback: T): T {
  if (raw == null) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function persist(key: string, value: unknown): void {
  const id = userId();
  const next = { ...readTraderPrefs(id), [key]: JSON.stringify(value) };
  writeTraderPrefs(next, id);
  if (hasCloudSession()) {
    api.savePreferences(next).catch((error: unknown) => {
      markAccountSyncPending();
      console.error('Failed to sync drawing styles and templates.', error);
      toast.error(
        'Drawing templates',
        'Could not sync drawing templates to your account.',
      );
    });
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(DRAWING_STYLES_EVENT));
  }
}

/** Style-only fields of a drawing (drops anchors/visibility/alert state). */
export function pickStyle(d: DrawingLine): StylePatch {
  const fibSettings = d.fibSettings ? structuredClone(d.fibSettings) : undefined;
  // Visibility belongs to the object: a new drawing must not disappear because
  // the previously edited Fib was restricted to another timeframe.
  if (fibSettings) {
    fibSettings.restrictTimeframes = false;
    fibSettings.timeframes = [];
  }
  const positionSettings = d.positionSettings
    ? structuredClone(d.positionSettings)
    : undefined;
  if (positionSettings) {
    positionSettings.restrictTimeframes = false;
    positionSettings.timeframes = [];
  }

  return {
    color: d.color,
    width: d.width,
    lineStyle: d.lineStyle,
    showPatternLabels: d.showPatternLabels,
    showNeckline: d.showNeckline,
    fillColor: d.fillColor,
    fillOpacity: d.fillOpacity,
    arrowStart: d.arrowStart,
    arrowEnd: d.arrowEnd,
    measure: d.measure,
    measureSettings: d.measureSettings ? structuredClone(d.measureSettings) : undefined,
    noteSettings: d.noteSettings ? structuredClone(d.noteSettings) : undefined,
    fontSize: d.fontSize,
    textColor: d.textColor,
    textAlign: d.textAlign,
    textPosition: d.textPosition,
    textAlongLine: d.textAlongLine,
    textOffsetX: d.textOffsetX,
    textOffsetY: d.textOffsetY,
    fontFamily: d.fontFamily,
    bold: d.bold,
    italic: d.italic,
    underline: d.underline,
    textBg: d.textBg,
    textBgColor: d.textBgColor,
    textBorder: d.textBorder,
    textBorderColor: d.textBorderColor,
    opacity: d.opacity,
    extendFromCurrent: d.extendFromCurrent,
    extendBars: d.extendBars,
    fibLevels: d.fibLevels ? [...d.fibLevels] : undefined,
    fibSettings,
    positionSettings,
    rectangleSettings: d.rectangleSettings
      ? structuredClone(d.rectangleSettings)
      : undefined,
    profitColor: d.profitColor,
    lossColor: d.lossColor,
    positionFillOpacity: d.positionFillOpacity,
    showPositionPrices: d.showPositionPrices,
    showPositionStats: d.showPositionStats,
    showPositionPriceLine: d.showPositionPriceLine,
    positionPriceLineColor: d.positionPriceLineColor,
    positionPriceLineStyle: d.positionPriceLineStyle,
    toolOptions: d.toolOptions ? structuredClone(d.toolOptions) : undefined,
  };
}

export function getStyleDefaults(): Record<string, StylePatch> {
  const stored = parse<unknown>(readTraderPrefs(userId())[DEFAULTS_KEY], {});
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    return {};
  }

  // Older defaults can contain visibility/anchors. Sanitize on read as well as
  // write so applying an old template cannot scope the next drawing.
  return Object.fromEntries(
    Object.entries(stored).flatMap(([type, value]) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? [[type, pickStyle(value as DrawingLine)]]
        : [],
    ),
  );
}

export function setTypeDefault(type: string, d: DrawingLine): void {
  const key = type === 'path' ? (d.pathPattern ?? d.pathKind ?? type) : type;
  persist(DEFAULTS_KEY, { ...getStyleDefaults(), [key]: pickStyle(d) });
}

export function templateMatchesType(
  template: DrawingTemplate,
  type: DrawingType,
): boolean {
  if (template.type) {
    return template.type === type;
  }
  // Older templates did not store their tool type.
  if (template.style.fibSettings || template.style.fibLevels) {
    return type === 'fibonacci' || type === 'fibextension';
  }
  if (
    template.style.positionSettings ||
    template.style.profitColor ||
    template.style.lossColor
  ) {
    return type === 'position';
  }
  if (template.style.rectangleSettings) {
    return type === 'rectangle';
  }

  return true;
}

export function getTemplates(type?: DrawingType): DrawingTemplate[] {
  const saved = parse<unknown>(readTraderPrefs(userId())[TEMPLATES_KEY], []);
  if (!Array.isArray(saved)) {
    return [];
  }

  return saved
    .filter(
      (item): item is DrawingTemplate =>
        !!item &&
        typeof item.name === 'string' &&
        !!item.style &&
        typeof item.style === 'object',
    )
    .filter((template) => !type || templateMatchesType(template, type));
}

export function saveTemplate(name: string, d: DrawingLine): void {
  const trimmed = name.trim().slice(0, 80);
  if (!trimmed) {
    return;
  }
  const templates = getTemplates().filter(
    (t) => t.name !== trimmed || !templateMatchesType(t, d.type),
  );
  templates.push({ name: trimmed, type: d.type, style: captureDrawingTemplateStyle(d) });
  persist(TEMPLATES_KEY, templates);
}

export function deleteTemplate(name: string, type?: DrawingType): void {
  persist(
    TEMPLATES_KEY,
    getTemplates().filter((t) => t.name !== name || t.type !== type),
  );
}

/** A complete appearance reset, with no object state, content or coordinates. */
export function defaultDrawingTemplate(
  drawing: DrawingLine,
  accent = '#089981',
): StylePatch {
  const type = drawing.type;
  const position = type === 'position';
  const fib = type === 'fibonacci' || type === 'fibextension';
  const base: DrawingLine = {
    id: '',
    type,
    price: 0,
    side: drawing.side,
    color: position ? '#787b86' : type === 'trendline' ? '#2196F3' : '#f0b90b',
    width: position || fib ? 1 : type === 'rectangle' ? 1.5 : 2,
    lineStyle: position ? 'dashed' : 'solid',
    opacity: 1,
    fillOpacity: 0.14,
    fontSize: type === 'text' ? 14 : position ? 11 : 12,
    fontFamily: 'Arial',
    bold: false,
    italic: false,
    underline: false,
    textBg: false,
    textBorder: false,
    textAlign: 'center',
    textPosition: 'above',
    textAlongLine: true,
    textOffsetX: 0,
    textOffsetY: 0,
    arrowStart: false,
    arrowEnd: false,
    extendFromCurrent: false,
    extendBars: 15,
    ...(position
      ? {
          profitColor: accent,
          lossColor: '#f23645',
          positionFillOpacity: 0.16,
          showPositionPrices: true,
          showPositionStats: true,
          showPositionPriceLine: true,
          positionPriceLineColor: '#94a3b8',
          positionPriceLineStyle: 'dashed',
        }
      : {}),
  };
  if (fib) {
    base.fibSettings = getFibSettings(base);
  }
  if (position) {
    base.positionSettings = getPositionSettings(base, accent);
  }
  if (type === 'rectangle') {
    base.rectangleSettings = getRectangleSettings(base);
  }

  return pickStyle(base);
}

export function captureDrawingTemplateStyle(drawing: DrawingLine): DrawingTemplateStyle {
  const selected = Object.fromEntries(
    Object.entries(pickStyle(drawing)).filter(([, value]) => value !== undefined),
  );
  const style = {
    ...defaultDrawingTemplate(drawing),
    ...selected,
    text: drawing.text ?? (drawing.type === 'text' ? 'Text' : ''),
  };
  if (drawing.type === 'fibonacci' || drawing.type === 'fibextension') {
    style.fibSettings = {
      ...getFibSettings(drawing),
      restrictTimeframes: false,
      timeframes: [],
    };
  }
  if (drawing.type === 'position') {
    style.positionSettings = {
      ...getPositionSettings(drawing),
      restrictTimeframes: false,
      timeframes: [],
    };
  }
  if (drawing.type === 'rectangle') {
    style.rectangleSettings = getRectangleSettings(drawing);
  }

  return { ...style, visibleTimeframes: drawingTimeframes(drawing) ?? null };
}

/** Named snapshots include visibility; old appearance-only snapshots keep it. */
export function drawingTemplatePatch(
  drawing: DrawingLine,
  style: DrawingTemplateStyle,
  accent?: string,
): Partial<DrawingLine> {
  const safe = pickStyle({ ...style, type: drawing.type } as DrawingLine);
  const selected = Object.fromEntries(
    Object.entries(safe).filter(([, value]) => value !== undefined),
  );
  const patch: Partial<DrawingLine> = {
    ...defaultDrawingTemplate(drawing, accent),
    ...structuredClone(selected),
  };
  const nested = drawing.type === 'position' ? style.positionSettings : style.fibSettings;
  const hasVisibility =
    Object.prototype.hasOwnProperty.call(style, 'visibleTimeframes') ||
    nested?.restrictTimeframes === true ||
    !!nested?.timeframes?.length;
  const timeframes = drawingTimeframes(
    hasVisibility ? ({ ...style, type: drawing.type } as DrawingLine) : drawing,
  );
  Object.assign(patch, drawingVisibilityPatch({ ...drawing, ...patch }, timeframes));
  // Missing text identifies an older appearance-only template. An explicitly
  // saved empty string clears the destination annotation instead.
  if (typeof style.text === 'string') {
    patch.text = style.text;
  }
  if (
    patch.positionSettings &&
    ['Long', 'Short'].includes(patch.positionSettings.entryLabel)
  ) {
    patch.positionSettings.entryLabel = drawing.side === 'short' ? 'Short' : 'Long';
  }

  return patch;
}
