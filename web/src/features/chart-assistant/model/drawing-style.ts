import {
  CHART_COLORS,
  type DrawingLine,
  type DrawingLineStyle,
} from '../../terminal/pages/trading/constants.ts';
import type { MarketFact } from './market-facts.ts';

/** Every drawing Zone AI creates carries this ID prefix so it can be cleared as a group. */
export const AI_DRAWING_PREFIX = 'zone-ai:';
export const MAX_AI_DRAWINGS = 12;

export type AiPalette = { bull: string; bear: string; neutral: string; muted: string };
export type AiRole = 'bull' | 'bear' | 'liquidity' | 'neutral';

const HEX = /^#[\da-f]{6}$/i;

export const DEFAULT_AI_PALETTE: AiPalette = {
  bull: CHART_COLORS.dark.positionLong,
  bear: CHART_COLORS.dark.positionShort,
  neutral: CHART_COLORS.dark.orderLine,
  muted: '#787b86',
};

/** Bullish/bearish colours follow the account candle colours when they are plain hex. */
export function aiPalette(colors: { up?: string; down?: string } = {}): AiPalette {
  return {
    ...DEFAULT_AI_PALETTE,
    bull: colors.up && HEX.test(colors.up) ? colors.up : DEFAULT_AI_PALETTE.bull,
    bear: colors.down && HEX.test(colors.down) ? colors.down : DEFAULT_AI_PALETTE.bear,
  };
}

export function isAiDrawing(drawing: Pick<DrawingLine, 'id'>) {
  return drawing.id.startsWith(AI_DRAWING_PREFIX);
}

/** Unlocked AI drawings only; locked ones were deliberately kept by the user. */
export function clearableAiDrawings(drawings: readonly DrawingLine[]) {
  return drawings.filter((drawing) => isAiDrawing(drawing) && !drawing.locked);
}

export function textRole(label: string | undefined): AiRole {
  const text = (label ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  if (/\b(bsl|ssl|eqh|eql|liquidity|thanh khoan)\b/.test(text)) {
    return 'liquidity';
  }
  const bullish = /\b(buy|bullish|demand|support|long|mua|tang|ho tro)\b/.test(text);
  const bearish = /\b(sell|bearish|supply|resistance|short|ban|giam|khang cu)\b/.test(
    text,
  );

  return bullish && !bearish ? 'bull' : bearish && !bullish ? 'bear' : 'neutral';
}

export function factRole(fact: MarketFact): AiRole {
  if ('dir' in fact) {
    return fact.dir;
  }
  if (fact.kind === 'BSL' || fact.kind === 'SSL') {
    return 'liquidity';
  }

  return 'neutral';
}

export function timeframeLabel(timeframe: string) {
  const match = /^(\d+)([smhdw])$/.exec(timeframe);
  if (!match) {
    return timeframe.toUpperCase();
  }

  const unit = match[2]!;

  return match[1]! + (unit === 's' || unit === 'm' ? unit : unit.toUpperCase());
}

/** Consistent, short names: "OB 4H", "FVG 1H", "BSL", "EQH", "CHoCH", "EQ 50%". */
export function factLabel(fact: MarketFact, timeframe: string) {
  const tf = timeframeLabel(timeframe);
  switch (fact.kind) {
    case 'OB':
    case 'FVG':
      return `${fact.kind} ${tf}`;
    case 'BSL':
      return fact.equal ? 'EQH' : 'BSL';
    case 'SSL':
      return fact.equal ? 'EQL' : 'SSL';
    case 'BOS':
    case 'CHoCH':
      return fact.scope === 'internal' ? `i${fact.kind}` : fact.kind;
    case 'EQ':
      return 'EQ 50%';
    case 'swingHigh':
      return `SH ${tf}`;
    case 'swingLow':
      return `SL ${tf}`;
    default:
      return fact.kind;
  }
}

export function cleanLabel(text: string | undefined) {
  const value = (text ?? '').replace(/\s+/g, ' ').trim();

  return value.length > 28 ? `${value.slice(0, 27)}…` : value;
}

/** Cohesive visual style for one AI drawing. Explicit model colours are ignored. */
export function aiStyle(
  type: DrawingLine['type'],
  role: AiRole,
  palette: AiPalette,
  fact?: MarketFact,
): Partial<DrawingLine> {
  const color =
    role === 'bull'
      ? palette.bull
      : role === 'bear'
        ? palette.bear
        : role === 'liquidity'
          ? palette.neutral
          : fact?.kind === 'EQ'
            ? palette.muted
            : palette.neutral;
  let lineStyle: DrawingLineStyle = 'solid';
  if (role === 'liquidity' || fact?.kind === 'CHoCH') {
    lineStyle = 'dashed';
  } else if (
    fact?.kind === 'EQ' ||
    (fact && 'scope' in fact && fact.scope === 'internal')
  ) {
    lineStyle = 'dotted';
  }
  const style: Partial<DrawingLine> = {
    color,
    width: 0.5,
    subpixelWidth: true,
    lineStyle,
    fontSize: 10,
    textColor: color,
  };
  if (type === 'rectangle') {
    Object.assign(style, {
      fillColor: color,
      fillOpacity: fact?.kind === 'FVG' ? 0.08 : 0.12,
      textAlign: 'right',
      textPosition: 'above',
    });
  }
  if (type === 'horizontal' || type === 'trendline') {
    Object.assign(style, { textAlign: 'right', textPosition: 'above' });
  }

  return style;
}

function labelPrice(drawing: DrawingLine) {
  return drawing.type === 'rectangle'
    ? Math.max(drawing.price, drawing.price2 ?? drawing.price)
    : drawing.price;
}

/**
 * Removes duplicate AI objects and merges labels that would overlap on the price
 * axis, so the chart shows "BSL · PDH" once instead of two stacked labels.
 */
export function declutter(drawings: DrawingLine[], tolerance: number) {
  const kept: DrawingLine[] = [];
  for (const drawing of drawings) {
    const duplicate = kept.some(
      (other) =>
        other.type === drawing.type &&
        Math.abs(other.price - drawing.price) <= tolerance / 2 &&
        Math.abs((other.price2 ?? 0) - (drawing.price2 ?? 0)) <= tolerance / 2 &&
        (drawing.type === 'horizontal' || other.time === drawing.time),
    );
    if (duplicate) {
      continue;
    }
    if (drawing.text && ['horizontal', 'rectangle'].includes(drawing.type)) {
      const near = kept.find(
        (other) =>
          other.text &&
          ['horizontal', 'rectangle'].includes(other.type) &&
          Math.abs(labelPrice(other) - labelPrice(drawing)) <= tolerance * 1.5,
      );
      if (near) {
        const parts = near.text!.split(' · ');
        if (parts.length < 3 && !parts.includes(drawing.text)) {
          near.text = cleanLabel([...parts, drawing.text].join(' · ')).slice(0, 40);
        }
        drawing.text = undefined;
      }
    }
    kept.push(drawing);
  }

  return kept;
}
