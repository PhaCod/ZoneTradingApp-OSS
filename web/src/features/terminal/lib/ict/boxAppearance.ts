import type { DrawingLine } from '../../pages/trading/constants.ts';
import {
  getRectangleSettings,
  type RectangleSettings,
} from '../chart-plugins/drawing-tools/rectangleSettings.ts';
import type { IctStyle } from './appearance.ts';
import type { IctBox, IctLine } from './engine.ts';
import { ictFontSize } from './textStyle.ts';

export type IctBoxStyle = Partial<
  Pick<
    DrawingLine,
    | 'fillColor'
    | 'fillOpacity'
    | 'opacity'
    | 'fontFamily'
    | 'bold'
    | 'italic'
    | 'underline'
    | 'textBg'
    | 'textBgColor'
    | 'textBorder'
    | 'textBorderColor'
  >
> & {
  borderColor?: string;
  rectangleSettings?: Partial<RectangleSettings>;
};

export function mergeIctBoxStyles(
  ...styles: (IctBoxStyle | undefined)[]
): IctBoxStyle | undefined {
  const present = styles.filter((style): style is IctBoxStyle => !!style);
  if (!present.length) {
    return undefined;
  }

  return {
    ...Object.assign({}, ...present),
    rectangleSettings: Object.assign(
      {},
      ...present.map((style) => style.rectangleSettings),
    ),
  };
}

export function normalizeIctBoxStyle(value: unknown): IctBoxStyle | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const raw = value as IctBoxStyle;
  const result: IctBoxStyle = {};
  for (const key of [
    'fillColor',
    'borderColor',
    'textBgColor',
    'textBorderColor',
  ] as const) {
    if (
      typeof raw[key] === 'string' &&
      (raw[key] === '' || /^#[\da-f]{6}$/i.test(raw[key]!))
    ) {
      result[key] = raw[key];
    }
  }
  for (const key of ['bold', 'italic', 'underline', 'textBg', 'textBorder'] as const) {
    if (typeof raw[key] === 'boolean') {
      result[key] = raw[key];
    }
  }
  if (typeof raw.fillOpacity === 'number' && Number.isFinite(raw.fillOpacity)) {
    result.fillOpacity = Math.max(0, Math.min(1, raw.fillOpacity));
  }
  if (typeof raw.opacity === 'number' && Number.isFinite(raw.opacity)) {
    result.opacity = Math.max(0, Math.min(1, raw.opacity));
  }
  if (['Arial', 'monospace', 'serif'].includes(raw.fontFamily ?? '')) {
    result.fontFamily = raw.fontFamily;
  }
  if (raw.rectangleSettings && typeof raw.rectangleSettings === 'object') {
    const full = getRectangleSettings({
      color: '#787b86',
      rectangleSettings: raw.rectangleSettings,
    } as DrawingLine);
    result.rectangleSettings = Object.fromEntries(
      Object.keys(raw.rectangleSettings)
        .filter((key) => key in full)
        .map((key) => [key, full[key as keyof RectangleSettings]]),
    );
  }

  return result;
}

export function isIctZone(styleKey?: string): boolean {
  return /^(?:fvg|ifvg)(?:Bull|Bear)$/.test(styleKey ?? '');
}

/** Adapt an indicator zone to the drawing renderer without chart anchors or handles. */
export function ictBoxDrawing(
  box: IctBox,
  style: IctStyle,
  midline?: IctLine,
): DrawingLine {
  const options = style.box;
  const source = style.lineColor || box.color;
  const alpha = box.color.length === 9 ? parseInt(box.color.slice(7), 16) / 255 : 1;
  const rectangleSettings = {
    showFill: true,
    showBorder: false,
    showCenterLine: !!midline,
    centerLineColor: midline?.color ?? source.slice(0, 7),
    centerLineWidth: 1,
    centerLineStyle: 'dashed' as const,
    textPlacement:
      style.textPosition === 'above'
        ? ('above' as const)
        : style.textPosition === 'below'
          ? ('below' as const)
          : ('inside' as const),
    textVertical: 'middle' as const,
    textPadding: 0,
    wrapText: false,
    autoFitText: false,
    clipText: false,
    ...options?.rectangleSettings,
  };

  return {
    id: box.id,
    type: 'rectangle',
    price: box.top,
    price2: box.bottom,
    color: options?.borderColor || source.slice(0, 7),
    width: style.lineWidth || style.lineScale,
    opacity: options?.opacity ?? 1,
    lineStyle: style.linePattern === 'auto' ? 'solid' : style.linePattern,
    fillColor: options?.fillColor || source.slice(0, 7),
    fillOpacity:
      options?.fillOpacity ??
      (source.length === 9 ? parseInt(source.slice(7), 16) / 255 : alpha),
    text: style.showText && !box.id.endsWith(':old') ? (style.labelText ?? box.text) : '',
    textColor: style.textColor || box.textColor || '#ffffff',
    fontSize: ictFontSize(box.textSize ?? 'tiny', style),
    fontFamily: options?.fontFamily,
    bold: options?.bold,
    italic: options?.italic,
    underline: options?.underline,
    textAlign:
      style.textAlign === 'auto'
        ? style.textAnchor === 'start'
          ? 'left'
          : style.textAnchor === 'middle'
            ? 'center'
            : 'right'
        : style.textAlign,
    textOffsetX: style.offsetX,
    textOffsetY: style.offsetY,
    textBg: options?.textBg,
    textBgColor: options?.textBgColor || '#131722',
    textBorder: options?.textBorder,
    textBorderColor:
      options?.textBorderColor || options?.borderColor || source.slice(0, 7),
    rectangleSettings: rectangleSettings as RectangleSettings,
  };
}
