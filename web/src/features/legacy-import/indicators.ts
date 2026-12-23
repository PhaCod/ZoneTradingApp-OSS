import { createIndicator } from '../indicators/registry/index.ts';
import type { IndicatorInstance } from '../indicators/registry/types.ts';
import { isJsonObject, type JsonObject } from '../../shared/types/json.ts';
import { storedObject } from './decode.ts';

const builtins: Record<string, string> = {
  SMA: 'builtin.sma',
  EMA: 'builtin.ema',
  RSI: 'builtin.rsi',
  MACD: 'builtin.macd',
  BOLL: 'builtin.bollinger',
  ATR: 'builtin.atr',
  STOCH: 'builtin.stochastic',
  VWAP: 'builtin.vwap',
};

export function importIndicators(
  value: unknown,
  storage: JsonObject,
  symbol: string,
  timeframe: string,
): IndicatorInstance[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((id): id is string => typeof id === 'string')
    .map((id) => {
      const definitionId = Object.hasOwn(builtins, id) ? builtins[id] : undefined;
      const settings = Object.fromEntries(
        Object.entries(storage).filter(
          ([key]) =>
            key.startsWith(`opencharts:indicator:${id}:`) ||
            (id === 'ICT' && key.startsWith('opencharts:ict:')),
        ),
      );
      const instance: IndicatorInstance = definitionId
        ? createIndicator(definitionId)
        : {
            id: crypto.randomUUID(),
            definitionId: `legacy.${id}`.slice(0, 200),
            version: 1,
            enabled: true,
            inputs: {},
            style: {},
            extensions: {},
          };
      const matching = Object.entries(settings).filter(([key]) =>
        key.endsWith(`:${symbol}:${timeframe}`),
      );
      const source = matching.length === 1 ? storedObject(matching[0]![1]) : {};
      if (
        ['ICT', 'ICT_HTF', 'DYNAMIC_PROFILE', 'SMC_FUSION'].includes(id) &&
        Object.keys(source).length
      ) {
        instance.inputs.settings = source;
      }
      // Only fields explicitly declared by the builtin can enter its calculation.
      // Preserve the original settings even when their renderer has not been ported.
      for (const key of Object.keys(instance.inputs)) {
        if (typeof source[key] === 'number' && Number.isFinite(source[key])) {
          instance.inputs[key] = source[key];
        }
      }
      if (isJsonObject(source.style)) {
        instance.style = source.style;
      }
      instance.extensions = { legacyId: id, settings };

      return instance;
    });
}
