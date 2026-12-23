import { ictStyleFor, type IctAppearance, type IctStyle } from './appearance.ts';
import type { IctLine } from './engine.ts';

export type StyledIctLine = IctLine & { resolvedStyle: IctStyle; mergedIds?: string[] };
const liquidity =
  /^(bsl$|ssl$|eq[hl]:|p[dwm][hl]$|asia:(true|false)$|lon:(true|false)$|ny:(true|false)$|mo:|nwog:)/;

function stablePick(ids: string[], length: number) {
  let hash = 2166136261;
  for (const char of [...ids].sort().join('|')) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  }

  return hash % length;
}

/** Combine same-price liquidity only while their time segments overlap. */
export function prepareIctLines(
  source: IctLine[],
  appearance: IctAppearance,
  tickSize: number,
): StyledIctLine[] {
  const styled = source.map((line): StyledIctLine => {
    const style = ictStyleFor(appearance, line.styleKey ?? line.id);

    return {
      ...line,
      resolvedStyle: style,
      width: style.lineWidth > 0 ? style.lineWidth : line.width * style.lineScale,
      color: style.lineColor || line.color,
      style: style.linePattern === 'auto' ? line.style : style.linePattern,
      text: line.id.endsWith(':poc') ? line.text : (style.labelText ?? line.text),
      textColor: style.textColor || line.textColor,
      offset: style.offsetPx == null ? line.offset : style.offsetPx,
    };
  });
  if (!appearance.mergeLiquidity) {
    return styled;
  }
  const result: StyledIctLine[] = [];
  const prices = new Map<number, StyledIctLine[]>();
  for (const line of styled) {
    if (line.y1 !== line.y2 || !liquidity.test(line.id)) {
      result.push(line);
      continue;
    }
    const price = Math.round((line.y1 / Math.max(tickSize, 1e-10)) * 10000);
    const bucket = prices.get(price) ?? [];
    bucket.push(line);
    prices.set(price, bucket);
  }
  for (const bucket of prices.values()) {
    const sorted = [...bucket].sort((a, b) => a.x1 - b.x1 || a.x2 - b.x2);
    let component: StyledIctLine[] = [];
    let end = -Infinity;
    const flush = () => {
      if (component.length === 1) {
        result.push(component[0]!);

        return;
      }
      const ids = component.map((line) => line.id);
      const ordered = [...component].sort(
        (a, b) => styled.indexOf(a) - styled.indexOf(b),
      );
      const winner = [...component].sort((a, b) => a.id.localeCompare(b.id))[
        stablePick(ids, component.length)
      ]!;
      const labels = [
        ...new Set(
          ordered
            .filter((line) => line.resolvedStyle.showText)
            .map((line) => line.text?.trim())
            .filter((text): text is string => !!text),
        ),
      ];
      result.push({
        ...winner,
        x1: Math.min(...component.map((line) => line.x1)),
        x2: end,
        textX: undefined,
        textY: undefined,
        text: labels.join('/'),
        mergedIds: ids,
        resolvedStyle: { ...winner.resolvedStyle, showText: labels.length > 0 },
      });
    };
    for (const line of sorted) {
      if (component.length && line.x1 > end) {
        flush();
        component = [];
        end = -Infinity;
      }
      component.push(line);
      end = Math.max(end, line.x2);
    }
    if (component.length) {
      flush();
    }
  }

  return result;
}
