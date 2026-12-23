import type { Candle } from '../../../shared/types/market.ts';
import type { JsonObject, JsonValue } from '../../../shared/types/json.ts';
import type { IndicatorPlot } from '../contracts.ts';
import type { MessageKey } from '../../../shared/i18n/types.ts';

export interface IndicatorInstance {
  id: string;
  definitionId: string;
  version: number;
  enabled: boolean;
  inputs: JsonObject;
  style: JsonObject;
  extensions?: JsonObject;
}

export interface IndicatorInput {
  key: string;
  label: string;
  labelKey?: MessageKey;
  group?: MessageKey;
  kind: 'number' | 'boolean' | 'text' | 'color' | 'select';
  defaultValue: JsonValue;
  min?: number;
  max?: number;
  step?: number;
  options?: readonly {
    value: string;
    label: string;
    labelKey?: MessageKey;
  }[];
}

/** Trusted native definitions. Pine document source is interpreted only by the isolated Pine Worker. */
export interface IndicatorDefinition {
  id: string;
  name: string;
  nameKey?: MessageKey;
  version: number;
  placement: 'overlay' | 'oscillator';
  descriptionKey?: MessageKey;
  styleControls?: boolean;
  allowMultiple?: boolean;
  inputs: readonly IndicatorInput[];
  calculate: (
    candles: readonly Candle[],
    inputs: JsonObject,
    style: JsonObject,
  ) => IndicatorPlot[];
}
