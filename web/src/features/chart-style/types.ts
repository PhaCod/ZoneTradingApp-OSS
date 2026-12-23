import {
  defaultPriceLineStyle,
  parsePriceLineStyle,
  type GlobalPriceLineStyle,
} from './price-lines.ts';
import {
  parseAccountAppearance,
  type AccountAppearance,
} from '../../shared/theme/account-appearance.ts';

export interface GlobalChartStyle extends GlobalPriceLineStyle {
  version: 1;
  background: string | null;
  upColor: string;
  downColor: string;
  wickUpColor: string;
  wickDownColor: string;
  borderVisible: boolean;
  borderUpColor: string;
  borderDownColor: string;
  applicationAppearance: AccountAppearance | null;
}

/**
 * Empty candle colors follow the active chart theme: bodies match the chart
 * background (hollow candles) while borders and wicks use the theme's up/down
 * accents. Saved hex values always win over these fallbacks.
 */
export const defaultChartStyle: GlobalChartStyle = {
  ...defaultPriceLineStyle,
  version: 1,
  background: null,
  upColor: '',
  downColor: '',
  wickUpColor: '',
  wickDownColor: '',
  borderVisible: true,
  borderUpColor: '',
  borderDownColor: '',
  applicationAppearance: null,
};

export function parseChartStyle(value: unknown): GlobalChartStyle {
  if (!value || typeof value !== 'object') {
    return { ...defaultChartStyle };
  }
  const input = value as Partial<GlobalChartStyle>;
  const result = {
    ...defaultChartStyle,
    ...parsePriceLineStyle(input as unknown as Record<string, unknown>),
  };
  result.applicationAppearance = parseAccountAppearance(input.applicationAppearance);
  for (const key of [
    'upColor',
    'downColor',
    'wickUpColor',
    'wickDownColor',
    'borderUpColor',
    'borderDownColor',
  ] as const) {
    const color = input[key];
    if (typeof color === 'string' && (color === '' || /^#[\da-f]{6}$/i.test(color))) {
      result[key] = color;
    }
  }
  result.borderVisible =
    typeof input.borderVisible === 'boolean'
      ? input.borderVisible
      : defaultChartStyle.borderVisible;
  result.background =
    typeof input.background === 'string' && /^#[\da-f]{6}$/i.test(input.background)
      ? input.background
      : null;

  return result;
}
