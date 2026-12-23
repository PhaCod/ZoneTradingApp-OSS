import type { GlobalChartStyle } from '../../chart-style/types.ts';
import { defaultChartStyle } from '../../chart-style/types.ts';
import { GLOBAL_PRICE_LINE_KEYS } from '../../chart-style/price-lines.ts';
import type { ChartPreferences } from '../hooks/useChartPreferences.ts';

let style: GlobalChartStyle = defaultChartStyle;
let change: (patch: Partial<GlobalChartStyle>) => void = () => {};
const fields = {
  candleUpColor: 'upColor',
  candleDownColor: 'downColor',
  candleUpWickColor: 'wickUpColor',
  candleDownWickColor: 'wickDownColor',
  candleUpBorderColor: 'borderUpColor',
  candleDownBorderColor: 'borderDownColor',
  colorBackground: 'background',
  showCandleBorders: 'borderVisible',
  ...(Object.fromEntries(GLOBAL_PRICE_LINE_KEYS.map((key) => [key, key])) as Record<
    (typeof GLOBAL_PRICE_LINE_KEYS)[number],
    (typeof GLOBAL_PRICE_LINE_KEYS)[number]
  >),
} as const;

export function configureTerminalAppearance(
  next: GlobalChartStyle,
  onChange: typeof change,
) {
  const changed = JSON.stringify(style) !== JSON.stringify(next);
  style = next;
  change = onChange;
  if (changed) {
    window.dispatchEvent(new Event('chart-preferences-updated'));
  }
}

export function applyGlobalAppearance(preferences: ChartPreferences): ChartPreferences {
  const next = { ...preferences };
  for (const [key, field] of Object.entries(fields)) {
    Object.assign(next, { [key]: style[field] ?? '' });
  }

  return next;
}

export function updateGlobalAppearance(patch: Partial<ChartPreferences>) {
  const global: Partial<GlobalChartStyle> = {};
  const local = { ...patch };
  for (const [key, field] of Object.entries(fields)) {
    const value = patch[key as keyof ChartPreferences];
    if (value !== undefined) {
      Object.assign(global, {
        [field]: value === '' ? defaultChartStyle[field] : value,
      });
      delete local[key as keyof ChartPreferences];
    }
  }
  if (Object.keys(global).length) {
    change(global);
  }

  return local;
}

/** Wick colors; empty (theme) wicks follow the effective candle borders. */
export function globalWickColors(borders: { borderUp: string; borderDown: string }) {
  return {
    wickUp: style.wickUpColor || borders.borderUp,
    wickDown: style.wickDownColor || borders.borderDown,
  };
}
