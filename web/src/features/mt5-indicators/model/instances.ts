import type { IndicatorInstance } from '../../indicators/registry/types.ts';
import type { JsonObject } from '../../../shared/types/json.ts';

/** Instances of an uploaded MT5 indicator: `mt5.<library id>`. */
export const MT5_PREFIX = 'mt5.';

export type Mt5Value = string | number | boolean;

/** MT5 has no second timeframes and only these minute periods. */
const MINUTES = new Set([
  1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720, 1440, 10080,
  43200,
]);

export const isMt5Indicator = (instance: Pick<IndicatorInstance, 'definitionId'>) =>
  instance.definitionId.startsWith(MT5_PREFIX);

export const mt5LibraryId = (instance: Pick<IndicatorInstance, 'definitionId'>) =>
  instance.definitionId.slice(MT5_PREFIX.length);

export function mt5Minutes(seconds: number): number | null {
  const minutes = seconds / 60;
  if (MINUTES.has(minutes)) {
    return minutes;
  }

  // A month in ZoneTrading's timeframe domain is 30 days.
  return seconds >= 28 * 86400 && seconds <= 31 * 86400 ? 43200 : null;
}

export function mt5Values(instance: IndicatorInstance): Record<string, Mt5Value> {
  const values = instance.inputs.values;
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    return {};
  }
  const result: Record<string, Mt5Value> = {};
  for (const [key, value] of Object.entries(values)) {
    if (
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    ) {
      result[key] = value;
    }
  }

  return result;
}

export function mt5Name(instance: IndicatorInstance): string {
  return typeof instance.inputs.name === 'string' && instance.inputs.name
    ? instance.inputs.name
    : 'MT5 indicator';
}

export function createMt5Instance(
  item: { id: string; name: string },
  values: Record<string, Mt5Value> = {},
): IndicatorInstance {
  return {
    id: crypto.randomUUID(),
    definitionId: `${MT5_PREFIX}${item.id}`,
    version: 1,
    enabled: true,
    inputs: { name: item.name, values: values as JsonObject },
    style: {},
    extensions: {},
  };
}

/** Text size of an instance's labels as a factor (style.textScale, 50–300 %). */
export const MT5_TEXT_SCALE = { min: 0.5, max: 3, step: 0.1 } as const;

export function mt5TextScale(instance: IndicatorInstance): number {
  const value = instance.style.textScale;

  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(MT5_TEXT_SCALE.max, Math.max(MT5_TEXT_SCALE.min, value))
    : 1;
}

/**
 * Whether objects placed in pixels (panels, buttons, labels) are shown
 * (style.screenPanels, default on). Dashboards sized for an MT5 window may cover
 * the chart; the indicator owns them, so they can only be hidden.
 */
export function mt5ScreenPanels(instance: IndicatorInstance): boolean {
  return instance.style.screenPanels !== false;
}

export function withMt5ScreenPanels(
  instance: IndicatorInstance,
  shown: boolean,
): IndicatorInstance {
  const style = { ...instance.style };
  if (shown) {
    delete style.screenPanels;
  } else {
    style.screenPanels = false;
  }

  return { ...instance, style };
}

export function withMt5TextScale(
  instance: IndicatorInstance,
  scale: number,
): IndicatorInstance {
  const style = { ...instance.style };
  if (Math.abs(scale - 1) < 1e-9) {
    delete style.textScale;
  } else {
    style.textScale = Math.round(scale * 100) / 100;
  }

  return { ...instance, style };
}

export function withMt5Values(
  instance: IndicatorInstance,
  values: Record<string, Mt5Value>,
): IndicatorInstance {
  return { ...instance, inputs: { ...instance.inputs, values: values as JsonObject } };
}
