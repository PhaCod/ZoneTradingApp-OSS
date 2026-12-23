import {
  mergeIctBoxStyles,
  normalizeIctBoxStyle,
  type IctBoxStyle,
} from './boxAppearance.ts';
export { ictFontSize, pineTextPixels } from './textStyle.ts';

export const ICT_STYLE_GROUPS = [
  'All',
  'Swing',
  'Equal highs/lows',
  'HTF levels',
  'Sessions',
  'Midnight open',
  'NWOG',
  'FVG / IFVG',
  'SMT',
  'EMAs',
] as const;
export type IctStyleGroup = (typeof ICT_STYLE_GROUPS)[number];
export const ICT_LINE_TARGETS = [
  ['bsl', 'BSL'],
  ['ssl', 'SSL'],
  ['eqh', 'EQH'],
  ['eql', 'EQL'],
  ['pdh', 'PDH'],
  ['pdl', 'PDL'],
  ['pwh', 'PWH'],
  ['pwl', 'PWL'],
  ['pmh', 'PMH'],
  ['pml', 'PML'],
  ['asiaHigh', 'Asia High'],
  ['asiaLow', 'Asia Low'],
  ['lonHigh', 'London High'],
  ['lonLow', 'London Low'],
  ['nyHigh', 'NY High'],
  ['nyLow', 'NY Low'],
  ['midnight', 'Midnight Open'],
  ['nwogHigh', 'NWOG High'],
  ['nwogLow', 'NWOG Low'],
  ['fvgBull', 'Bull FVG'],
  ['fvgBear', 'Bear FVG'],
  ['ifvgBull', 'Bull IFVG'],
  ['ifvgBear', 'Bear IFVG'],
  ['smtHigh', 'SMT High'],
  ['smtLow', 'SMT Low'],
  ['ema1', 'EMA 1'],
  ['ema2', 'EMA 2'],
  ['ema3', 'EMA 3'],
  ['ema4', 'EMA 4'],
] as const;
export type IctStyle = {
  lineScale: number;
  textScale: number;
  fontSize: number;
  textAnchor: 'auto' | 'start' | 'middle' | 'end';
  textAlign: 'auto' | 'left' | 'center' | 'right';
  textPosition: 'auto' | 'above' | 'on' | 'below';
  textAlongLine: boolean;
  offsetX: number;
  offsetY: number;
  showText: boolean;
  lineWidth: number;
  linePattern: 'auto' | 'solid' | 'dashed' | 'dotted' | 'dash-dot';
  lineColor: string;
  textColor: string;
  labelText: string | null;
  offsetPx: number | null;
  box?: IctBoxStyle;
};
export type IctAppearance = {
  base: IctStyle;
  groups: Partial<Record<IctStyleGroup, Partial<IctStyle>>>;
  lines: Record<string, Partial<IctStyle>>;
  mergeLiquidity: boolean;
};
export const ICT_DEFAULT_STYLE: IctStyle = {
  lineScale: 0.65,
  textScale: 0.8,
  fontSize: 0,
  textAnchor: 'auto',
  textAlign: 'auto',
  textPosition: 'auto',
  textAlongLine: true,
  offsetX: 0,
  offsetY: 0,
  showText: true,
  lineWidth: 0,
  linePattern: 'auto',
  lineColor: '',
  textColor: '',
  labelText: null,
  offsetPx: null,
};

function pixelOffsets(
  raw: Partial<IctStyle> & { offsetTicks?: number | null },
): Partial<IctStyle> {
  const { offsetTicks, ...style } = raw;

  // Keep saved numeric distances when migrating. They now mean screen pixels;
  // converting a price distance would require a particular viewport/zoom.
  return !('offsetPx' in style) && offsetTicks !== undefined
    ? { ...style, offsetPx: offsetTicks }
    : style;
}

function numeric(value: unknown, min: number, max: number, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, value))
    : fallback;
}

function cleanStyle(raw: Partial<IctStyle>, fallback: IctStyle): IctStyle {
  const choice = <K extends keyof IctStyle>(key: K, allowed: readonly IctStyle[K][]) =>
    allowed.includes(raw[key] as IctStyle[K]) ? raw[key]! : fallback[key];
  const color = (value: unknown, fallback: string) =>
    typeof value === 'string' &&
    (value === '' || /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value))
      ? value
      : fallback;

  return {
    lineScale: numeric(raw.lineScale, 0.01, 4, fallback.lineScale),
    textScale: numeric(raw.textScale, 0.1, 3, fallback.textScale),
    lineWidth: numeric(raw.lineWidth, 0, 10, fallback.lineWidth),
    linePattern: choice('linePattern', ['auto', 'solid', 'dashed', 'dotted', 'dash-dot']),
    lineColor: color(raw.lineColor, fallback.lineColor),
    textColor: color(raw.textColor, fallback.textColor),
    labelText:
      typeof raw.labelText === 'string' || raw.labelText === null
        ? raw.labelText
        : fallback.labelText,
    offsetPx:
      raw.offsetPx === null
        ? null
        : raw.offsetPx === undefined
          ? fallback.offsetPx
          : numeric(raw.offsetPx, -500, 500, fallback.offsetPx ?? 0),
    fontSize: numeric(raw.fontSize, 0, 64, fallback.fontSize),
    offsetX: numeric(raw.offsetX, -500, 500, fallback.offsetX),
    offsetY: numeric(raw.offsetY, -500, 500, fallback.offsetY),
    textAnchor: choice('textAnchor', ['auto', 'start', 'middle', 'end']),
    textAlign: choice('textAlign', ['auto', 'left', 'center', 'right']),
    textPosition: choice('textPosition', ['auto', 'above', 'on', 'below']),
    textAlongLine:
      typeof raw.textAlongLine === 'boolean' ? raw.textAlongLine : fallback.textAlongLine,
    showText: typeof raw.showText === 'boolean' ? raw.showText : fallback.showText,
    box: raw.box === undefined ? fallback.box : normalizeIctBoxStyle(raw.box),
  };
}

export function normalizeIctAppearance(value: unknown): IctAppearance {
  const raw = value && typeof value === 'object' ? (value as Partial<IctAppearance>) : {};
  const base = cleanStyle(
    pixelOffsets(raw.base && typeof raw.base === 'object' ? raw.base : {}),
    ICT_DEFAULT_STYLE,
  );
  const groups: IctAppearance['groups'] = {};
  for (const group of ICT_STYLE_GROUPS.slice(1)) {
    const saved = raw.groups?.[group];
    if (!saved || typeof saved !== 'object') {
      continue;
    }
    const style = pixelOffsets(saved);
    const full = cleanStyle(style, base);
    groups[group] = Object.fromEntries(
      Object.keys(style)
        .filter((key) => key in full)
        .map((key) => [key, full[key as keyof IctStyle]]),
    );
  }
  const lines: IctAppearance['lines'] = {};
  for (const [key] of ICT_LINE_TARGETS) {
    const saved = raw.lines?.[key];
    if (!saved || typeof saved !== 'object') {
      continue;
    }
    const style = pixelOffsets(saved);
    const full = cleanStyle(style, { ...base, ...groups[ictStyleGroup(key)] });
    lines[key] = Object.fromEntries(
      Object.keys(style)
        .filter((key) => key in full)
        .map((key) => [key, full[key as keyof IctStyle]]),
    );
  }

  return { base, groups, lines, mergeLiquidity: raw.mergeLiquidity !== false };
}
export function ictStyleGroup(id: string): IctStyleGroup {
  if (/^(bsl|ssl)/.test(id)) {
    return 'Swing';
  }
  if (/^eq/.test(id)) {
    return 'Equal highs/lows';
  }
  if (/^(pdh|pdl|pwh|pwl|pmh|pml)/.test(id)) {
    return 'HTF levels';
  }
  if (/^(asia|lon|ny)(:|High|Low)/.test(id)) {
    return 'Sessions';
  }
  if (/^(mo:|midnight)/.test(id)) {
    return 'Midnight open';
  }
  if (/^nwog/.test(id)) {
    return 'NWOG';
  }
  if (/^(zone:|fvg|ifvg)/.test(id)) {
    return 'FVG / IFVG';
  }
  if (/^smt/.test(id)) {
    return 'SMT';
  }

  return 'EMAs';
}
export function ictLineKey(id: string): string {
  const session = /^(asia|lon|ny):(true|false)$/.exec(id);
  if (session) {
    return `${session[1]}${session[2] === 'true' ? 'High' : 'Low'}`;
  }
  if (id.startsWith('nwog:')) {
    return id.endsWith(':true') ? 'nwogHigh' : 'nwogLow';
  }
  if (id.startsWith('mo:')) {
    return 'midnight';
  }
  if (id.startsWith('smt:')) {
    return id.startsWith('smt:h:') ? 'smtHigh' : 'smtLow';
  }

  return id.split(':')[0]!;
}
export function ictStyleFor(appearance: IctAppearance, id: string): IctStyle {
  const key = ictLineKey(id);
  const group = appearance.groups[ictStyleGroup(id)];
  const line = appearance.lines?.[key];

  return {
    ...appearance.base,
    ...group,
    ...line,
    box: mergeIctBoxStyles(appearance.base.box, group?.box, line?.box),
  };
}
/** SMT distances point away from the selected side of the line. Other ICT
 * labels retain their existing signed offset behaviour.
 */
export function ictTextPlacement(
  id: string,
  style: IctStyle,
  offset = 0,
): { baseline: CanvasTextBaseline; offsetY: number } {
  const key = ictLineKey(id);
  const smt = key === 'smtHigh' || key === 'smtLow';
  const position =
    smt && style.textPosition === 'auto'
      ? key === 'smtHigh'
        ? 'above'
        : 'below'
      : style.textPosition;
  const baseline =
    position === 'above' ? 'bottom' : position === 'below' ? 'top' : 'middle';
  const distance = Math.abs(offset);

  return {
    baseline,
    offsetY:
      style.offsetY +
      (smt
        ? position === 'above'
          ? -distance
          : position === 'below'
            ? distance
            : 0
        : -offset + (position === 'above' ? -2 : position === 'below' ? 2 : 0)),
  };
}
