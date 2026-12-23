import type { IctInput } from './settings.ts';

/** Presentation controls have one home; saved source inputs remain intact. */
export function isIctInputAppearance(item: IctInput): boolean {
  return (
    item.type === 'color' ||
    item.type === 'font-size' ||
    /(?:StyleOpt|LineWidth|OpenWidth)$/i.test(item.key) ||
    (item.type === 'string' && /Text$/.test(item.key)) ||
    /^(?:bsl|ssl|midnightOpen)OffsetTicks$/.test(item.key) ||
    item.key === 'showMidline' ||
    item.key === 'fvgTextRightSpaces'
  );
}

/** Session backgrounds have no per-line counterpart. */
export function isIctUniqueStyleInput(item: IctInput): boolean {
  return /^(?:asia|lon|ny)BgColor$/.test(item.key);
}
