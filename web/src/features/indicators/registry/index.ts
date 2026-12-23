import { builtinIndicators } from './builtins.ts';
import { customIndicators } from './custom.ts';
import type { IndicatorDefinition, IndicatorInstance } from './types.ts';

const definitions = new Map<string, IndicatorDefinition>();
for (const definition of [...builtinIndicators, ...customIndicators]) {
  if (definitions.has(definition.id)) {
    throw new Error(`Duplicate indicator definition: ${definition.id}`);
  }
  definitions.set(definition.id, definition);
}

export const indicatorDefinitions = [...definitions.values()];
export const indicatorDefinition = (id: string) => definitions.get(id);

export function createIndicator(definitionId: string): IndicatorInstance {
  const definition = indicatorDefinition(definitionId);
  if (!definition) {
    throw new Error(`Unknown indicator: ${definitionId}`);
  }

  return {
    id: crypto.randomUUID(),
    definitionId,
    version: definition.version,
    enabled: true,
    inputs: Object.fromEntries(
      definition.inputs.map((input) => [input.key, structuredClone(input.defaultValue)]),
    ),
    style: {},
    extensions: {},
  };
}

export function migrateIndicator(value: unknown): IndicatorInstance | null {
  if (typeof value === 'string') {
    const aliases: Record<string, string> = {
      'SMA 20': 'builtin.sma',
      'EMA 50': 'builtin.ema',
      VWAP: 'builtin.vwap',
      'Bollinger Bands': 'builtin.bollinger',
      'RSI 14': 'builtin.rsi',
      MACD: 'builtin.macd',
      'ATR 14': 'builtin.atr',
      Stochastic: 'builtin.stochastic',
    };
    const definitionId = aliases[value];

    return definitionId
      ? createIndicator(definitionId)
      : {
          id: crypto.randomUUID(),
          definitionId: value,
          version: 1,
          enabled: true,
          inputs: {},
          style: {},
          extensions: {},
        };
  }
  if (!value || typeof value !== 'object') {
    return null;
  }
  const instance = value as Partial<IndicatorInstance>;
  const inputs =
    instance.definitionId === 'ict.market-structure' &&
    instance.version === 1 &&
    instance.inputs
      ? {
          structureMode: 'swing',
          mssConfirmation: 'displacement',
          mssLineWidth: instance.inputs.lineWidth ?? 1,
          msbLineWidth: instance.inputs.lineWidth ?? 1,
          ...instance.inputs,
        }
      : instance.inputs;

  return typeof instance.id === 'string' &&
    typeof instance.definitionId === 'string' &&
    typeof instance.version === 'number' &&
    !!instance.inputs &&
    typeof instance.inputs === 'object' &&
    !!instance.style &&
    typeof instance.style === 'object'
    ? ({
        ...instance,
        inputs,
        enabled: instance.enabled !== false,
        extensions: instance.extensions ?? {},
      } as IndicatorInstance)
    : null;
}
