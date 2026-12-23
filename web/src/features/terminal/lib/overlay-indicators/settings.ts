import { FUSION_FIELDS } from '../smc-fusion/settings.ts';
import { PINE_INPUTS as profile } from './dynamic-profile-inputs.ts';
import { PINE_INPUTS as htf } from './htf-candles-inputs.ts';
export type OverlayKind = 'ICT_HTF' | 'DYNAMIC_PROFILE' | 'SMC_FUSION';
export type Values = Record<string, string | number | boolean>;
export type Field = {
  key: string;
  type: string;
  label: string;
  group: string;
  default: string | number | boolean;
  options?: readonly (string | number)[];
  min?: number;
  max?: number;
  step?: number;
  tooltip?: string;
};
const number = (
  key: string,
  label: string,
  value: number,
  min: number,
  max: number,
  step = 1,
  group = 'Layout & Style',
): Field => ({ key, label, default: value, min, max, step, group, type: 'float' });
const extras: Record<OverlayKind, Field[]> = {
  SMC_FUSION: [],
  ICT_HTF: [
    number('borderWidth', 'Border width (px)', 0.5, 0.01, 10, 0.01),
    number('wickWidth', 'Wick width (px)', 0.5, 0.01, 10, 0.01),
    number('textOffsetX', 'Text horizontal offset (px)', 0, -500, 500),
    number('textOffsetY', 'Text vertical offset (px)', 6, -500, 500),
  ],
  DYNAMIC_PROFILE: [
    number(
      'profileOpacity',
      'Volume profile opacity (%)',
      100,
      0,
      100,
      1,
      'Profile Display',
    ),
    number('profileRowGap', 'Histogram row spacing (%)', 0, 0, 40, 1, 'Profile Display'),
    {
      key: 'extendFromCurrent',
      label: 'Extend from current bar',
      type: 'bool',
      default: true,
      group: 'Layout & Style',
    },
    number('extendBars', 'Bars beyond current candle', 15, 0, 500),
    number('lineWidth', 'Level line width (px)', 0.5, 0.01, 10, 0.01),
    number('pocWidth', 'POC line width (px)', 1, 0.01, 10, 0.01),
    number('textOffsetX', 'Text horizontal offset (px)', 4, -500, 500),
    number('textOffsetY', 'Text vertical offset (px)', 0, -500, 500),
    number(
      'pinnedProfileWidth',
      'Pinned profile width (px)',
      160,
      20,
      600,
      1,
      'Profile Display',
    ),
    number(
      'profileEdgePadding',
      'Chart edge spacing (px)',
      8,
      0,
      100,
      1,
      'Profile Display',
    ),
  ],
};
export const OVERLAY_NAMES: Record<OverlayKind, string> = {
  ICT_HTF: 'ICT HTF Candles',
  DYNAMIC_PROFILE: 'Dynamic Profile',
  SMC_FUSION: 'SMC Fusion',
};
export function overlayFields(kind: OverlayKind): Field[] {
  return [
    ...(kind === 'ICT_HTF' ? htf : kind === 'SMC_FUSION' ? FUSION_FIELDS : profile),
    ...extras[kind],
  ]
    .filter((item) => kind !== 'DYNAMIC_PROFILE' || item.key !== 'profileTransparency')
    .map((original) => {
      const item = { ...original } as Field;
      if (item.key === 'profileOpacity') {
        item.tooltip =
          'Histogram opacity, independent of contrast and color transparency. Volume bars sit above candles; other indicator elements stay below.';
      }
      if (kind === 'DYNAMIC_PROFILE' && item.key === 'resolution') {
        delete item.max;
      }
      if (kind === 'DYNAMIC_PROFILE' && item.key === 'profilePlacement') {
        Object.assign(item, {
          options: ['Right', 'Left', 'Stick right', 'Stick left'],
          tooltip:
            'Right / Left follow the profile bars. Stick right / Stick left stay at the chart edge while panning or zooming.',
        });
      }
      if (kind === 'DYNAMIC_PROFILE' && item.key === 'profileWidth') {
        item.label = 'Width (bars)';
      }
      if (kind === 'DYNAMIC_PROFILE' && item.key === 'profileOffset') {
        item.label = 'Offset (bars)';
      }
      if (/^tf_htf/.test(item.key)) {
        item.label = `HTF ${item.key.slice(-1)} timeframe`;
      }
      if (/^num_htf/.test(item.key)) {
        Object.assign(item, {
          label: `HTF ${item.key.slice(-1)} candles`,
          min: 1,
          max: 50,
        });
      }
      if (item.key.startsWith('cfg_trace_') && item.key.endsWith('_size')) {
        Object.assign(item, {
          type: 'float',
          min: 0.01,
          max: 10,
          step: 0.01,
          options: undefined,
          label: item.label + ' (px)',
        });
      }
      if (item.key.startsWith('cfg_bull_')) {
        item.label = 'Bullish ' + item.key.slice(9).replaceAll('_', ' ');
      }
      if (item.key.startsWith('cfg_bear_')) {
        item.label = 'Bearish ' + item.key.slice(9).replaceAll('_', ' ');
      }
      if (item.type === 'int' && item.min === undefined) {
        item.min = 0;
        item.max = 500;
      }

      return item;
    });
}
export function normalizeOverlay(kind: OverlayKind, raw: unknown): Values {
  const saved = raw && typeof raw === 'object' ? (raw as Values) : {};
  const values: Values = {};
  for (const item of overlayFields(kind)) {
    const value = saved[item.key];
    values[item.key] = item.default;
    if (item.type === 'bool' && typeof value === 'boolean') {
      values[item.key] = value;
    } else if (
      ['int', 'float'].includes(item.type) &&
      typeof value === 'number' &&
      Number.isFinite(value)
    ) {
      values[item.key] = Math.max(
        item.min ?? -Infinity,
        Math.min(item.max ?? Infinity, item.type === 'int' ? Math.round(value) : value),
      );
    } else if (
      item.type === 'color' &&
      typeof value === 'string' &&
      /^#[a-f\d]{6}([a-f\d]{2})?$/i.test(value)
    ) {
      values[item.key] = value;
    } else if (
      typeof value === 'string' &&
      item.type !== 'color' &&
      (!item.options || item.options.includes(value))
    ) {
      values[item.key] = value;
    }
  }

  return values;
}
