import type { IctStyle } from './appearance.ts';

export function pineTextPixels(option: string | number): number {
  const named: Record<string, number> = {
    micro: 6,
    tiny: 10,
    small: 12,
    normal: 14,
    large: 18,
    huge: 24,
  };

  return typeof option === 'number'
    ? option
    : (named[option] ?? Number.parseFloat(option)) || 10;
}
export function ictFontSize(option: string, style: IctStyle): number {
  if (style.fontSize > 0) {
    return Math.max(1, style.fontSize);
  }

  return Math.max(1, pineTextPixels(option) * (/^\d/.test(option) ? 1 : style.textScale));
}
