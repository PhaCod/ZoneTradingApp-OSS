import type { IndicatorInput } from '../../indicators/registry/types.ts';
import type { PineInput } from '../runtime/types.ts';

export function pineInputField(input: PineInput): IndicatorInput {
  const source = input.kind === 'source';
  const options = source
    ? ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4', 'hlcc4', 'volume']
    : input.options?.map(String);
  const numeric = ['int', 'float', 'price', 'time'].includes(input.kind);

  return {
    key: input.id,
    label: input.title || input.id,
    kind: options?.length
      ? 'select'
      : input.kind === 'bool'
        ? 'boolean'
        : input.kind === 'color'
          ? 'color'
          : numeric
            ? 'number'
            : 'text',
    defaultValue: input.defval ?? input.sourceName ?? '',
    min: input.min ?? -Number.MAX_SAFE_INTEGER,
    max: input.max ?? Number.MAX_SAFE_INTEGER,
    step: input.step ?? (input.kind === 'int' || input.kind === 'time' ? 1 : 0.01),
    options: options?.map((value) => ({ value, label: value })),
  };
}
