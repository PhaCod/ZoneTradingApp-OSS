// MPL-2.0: derived from the user-supplied ICT.pine input contract.
import {
  normalizeIctAppearance,
  pineTextPixels,
  type IctAppearance,
} from './appearance.ts';
import { ICT_INPUTS } from './inputs.ts';

export type IctInputKey = (typeof ICT_INPUTS)[number]['key'];
export type IctValue = string | number | boolean;
export type IctInputs = Record<IctInputKey, IctValue>;
export type IctInput = {
  key: IctInputKey;
  type: string;
  default: IctValue;
  label: string;
  group: string;
  min?: number;
  max?: number;
  step?: number;
  options?: readonly string[];
  tooltip?: string;
  inline?: string;
};
export type IctSettings = {
  inputs: IctInputs;
  visible: boolean;
  timeframes: string[];
  appearance: IctAppearance;
};
export const ICT_GROUPS = [...new Set(ICT_INPUTS.map((item) => item.group))];
export const ICT_DEFAULT_INPUTS = Object.fromEntries(
  ICT_INPUTS.map((item) => [item.key, item.default]),
) as IctInputs;
export function expandedIctInput(item: IctInput): IctInput {
  if (item.key === 'smtOffsetTicks') {
    return {
      ...item,
      type: 'float',
      min: 0,
      max: 500,
      step: 0.5,
      label: 'Shared text distance (px)',
      tooltip:
        'Distance from the selected side of each SMT line. Automatic places high-pivot labels above and low-pivot labels below. Override each side in Lines.',
    };
  }
  if (/(LineWidth|OpenWidth)$/.test(item.key)) {
    return { ...item, type: 'float', min: 0.01, step: 0.01 };
  }
  // Retain the Pine storage key for saved inputs, expose screen-space offsets.
  if (/OffsetTicks$/.test(item.key)) {
    return {
      ...item,
      type: 'float',
      min: -500,
      max: 500,
      step: 0.5,
      label: item.label.replace(/ticks/gi, 'px'),
      tooltip:
        'Text distance in CSS pixels. Positive moves up; negative moves down. Independent of price zoom and tick size.',
    };
  }
  if (/SizeOpt$/.test(item.key)) {
    return {
      ...item,
      type: 'font-size',
      min: 1,
      max: 64,
      step: 0.5,
      options: undefined,
      label: `${item.label} (px)`,
    };
  }

  return item;
}

export function normalizeIctSettings(raw: unknown): IctSettings {
  const settings = raw && typeof raw === 'object' ? (raw as Partial<IctSettings>) : {};
  const inputs = { ...ICT_DEFAULT_INPUTS };
  for (const original of ICT_INPUTS as readonly IctInput[]) {
    const item = expandedIctInput(original);
    const value = settings.inputs?.[item.key];
    if (item.type === 'font-size') {
      if (typeof value === 'number' && Number.isFinite(value)) {
        inputs[item.key] = Math.max(1, Math.min(64, value));
      } else if (
        typeof value === 'string' &&
        /^(micro|tiny|small|normal|large|huge|\d+(\.\d+)?( px)?)$/.test(value)
      ) {
        inputs[item.key] = /^\d/.test(value)
          ? Math.max(1, Math.min(64, pineTextPixels(value)))
          : value;
      }
    } else if (item.type === 'bool') {
      if (typeof value === 'boolean') {
        inputs[item.key] = value;
      }
    } else if (item.type === 'int' || item.type === 'float') {
      if (typeof value === 'number' && Number.isFinite(value)) {
        const number = item.key === 'smtOffsetTicks' ? Math.abs(value) : value;
        inputs[item.key] = Math.max(
          item.min ?? -Infinity,
          Math.min(
            item.max ?? Infinity,
            item.type === 'int' ? Math.round(number) : number,
          ),
        );
      }
    } else if (
      typeof value === 'string' &&
      (!item.options || item.options.includes(value)) &&
      (item.type !== 'color' || /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)) &&
      (item.type !== 'session' ||
        /^([01]\d|2[0-3])[0-5]\d-([01]\d|2[0-3])[0-5]\d(?::[1-7]+)?$/.test(value))
    ) {
      inputs[item.key] = value;
    }
  }

  return {
    inputs,
    appearance: normalizeIctAppearance(settings.appearance),
    visible: settings.visible !== false,
    timeframes: Array.isArray(settings.timeframes)
      ? settings.timeframes.filter((tf): tf is string => typeof tf === 'string')
      : [],
  };
}
