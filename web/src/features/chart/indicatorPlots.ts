import type { Candle } from '../../shared/types/market.ts';
import type { IndicatorInstance } from '../indicators/registry/types.ts';
import type { IndicatorPlot } from '../indicators/contracts.ts';
import { indicatorDefinition } from '../indicators/registry/index.ts';

function calculate(
  candles: readonly Candle[],
  instance: IndicatorInstance,
): IndicatorPlot[] {
  const definition = indicatorDefinition(instance.definitionId);
  if (!definition || !instance.enabled || instance.version > definition.version) {
    return [];
  }

  return definition
    .calculate(candles, instance.inputs, instance.style)
    .map((plot) => ({ ...plot, id: `${instance.id}:${plot.id}` }));
}

export function indicatorPlots(
  candles: readonly Candle[],
  selected: readonly IndicatorInstance[],
): IndicatorPlot[] {
  return selected
    .filter(
      (instance) => indicatorDefinition(instance.definitionId)?.placement === 'overlay',
    )
    .flatMap((instance) => calculate(candles, instance));
}

export function oscillatorPlots(
  candles: readonly Candle[],
  selected: readonly IndicatorInstance[],
) {
  return selected
    .filter(
      (instance) =>
        indicatorDefinition(instance.definitionId)?.placement === 'oscillator' &&
        instance.enabled,
    )
    .map((instance) => {
      const definition = indicatorDefinition(instance.definitionId)!;
      const period =
        typeof instance.inputs.period === 'number' ? ` ${instance.inputs.period}` : '';

      return {
        id: instance.id,
        label: `${definition.name}${period}`,
        localizedNameKey: definition.nameKey,
        period,
        plots: calculate(candles, instance),
      };
    });
}
