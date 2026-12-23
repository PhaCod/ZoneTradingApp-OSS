/** Account-wide price-line styles. Visibility remains a pane preference. */
export const defaultPriceLineStyle = {
  colorBidLine: '',
  colorAskLine: '',
  bidLineWidth: '1',
  askLineWidth: '1',
  bidLineStyle: 'dashed',
  askLineStyle: 'dashed',
  bidLabelVisible: true,
  askLabelVisible: true,
  bidLabelTitle: 'Bid',
  askLabelTitle: 'Ask',
  colorBidLabelBg: '',
  colorAskLabelBg: '',
  colorBidLabelText: '#ffffff',
  colorAskLabelText: '#ffffff',
  colorCurrentPriceBg: '',
  colorCurrentPriceText: '',
  colorCurrentPriceLine: '',
  colorCurrentPriceCountdown: '',
  currentPriceLineWidth: '1',
  currentPriceLineStyle: 'dotted',
  currentPriceLabelFontSize: '11',
  currentPriceCountdownFontSize: '',
  currentPriceCountdownPaddingTop: '1.5',
  currentPriceLabelWidth: '92',
  currentPriceLabelMarginRight: '4',
  currentPriceLabelGap: '4',
  currentPriceLabelPaddingLeft: '6',
  currentPriceLabelPaddingRight: '6',
  currentPriceLabelPaddingY: '3',
  currentPriceCountdownPosition: 'left' as 'right' | 'left' | 'top' | 'bottom',
};

export type GlobalPriceLineStyle = typeof defaultPriceLineStyle;
export const GLOBAL_PRICE_LINE_KEYS = Object.keys(
  defaultPriceLineStyle,
) as (keyof GlobalPriceLineStyle)[];

const ranges: Record<string, readonly [number, number]> = {
  bidLineWidth: [1, 4],
  askLineWidth: [1, 4],
  currentPriceLineWidth: [1, 4],
  currentPriceLabelFontSize: [8, 24],
  currentPriceCountdownFontSize: [8, 24],
  currentPriceCountdownPaddingTop: [0, 12],
  currentPriceLabelWidth: [64, 240],
  currentPriceLabelMarginRight: [0, 40],
  currentPriceLabelGap: [0, 24],
  currentPriceLabelPaddingLeft: [0, 24],
  currentPriceLabelPaddingRight: [0, 24],
  currentPriceLabelPaddingY: [0, 12],
};

export function parsePriceLineStyle(
  value: Record<string, unknown>,
): GlobalPriceLineStyle {
  const result = { ...defaultPriceLineStyle };
  for (const key of GLOBAL_PRICE_LINE_KEYS) {
    const next = value[key];
    if (typeof next !== typeof result[key]) {
      continue;
    }
    if (typeof next === 'boolean') {
      Object.assign(result, { [key]: next });
    } else if (typeof next === 'string') {
      let valid: boolean;
      if (key.startsWith('color')) {
        valid = next === '' || /^#[\da-f]{6}$/i.test(next);
      } else if (key.endsWith('LineStyle')) {
        valid = ['solid', 'dashed', 'dotted'].includes(next);
      } else if (key === 'currentPriceCountdownPosition') {
        valid = ['left', 'right', 'top', 'bottom'].includes(next);
      } else if (ranges[key]) {
        const [min, max] = ranges[key];
        valid =
          next === '' ||
          (Number.isFinite(Number(next)) && Number(next) >= min && Number(next) <= max);
      } else {
        valid = next.length <= 40;
      }
      if (valid) {
        Object.assign(result, { [key]: next });
      }
    }
  }

  return result;
}
