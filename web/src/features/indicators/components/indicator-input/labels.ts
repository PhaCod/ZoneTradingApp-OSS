import type { MessageKey } from '../../../../shared/i18n/types.ts';
import type { IndicatorInput } from '../../registry/types.ts';

const labels: Record<string, MessageKey> = {
  period: 'period',
  fast: 'fastPeriod',
  slow: 'slowPeriod',
  signal: 'signalPeriod',
  deviations: 'deviations',
  smoothing: 'smoothing',
};

export function indicatorInputLabel(
  input: IndicatorInput,
  t: (key: MessageKey) => string,
) {
  const key = input.labelKey ?? labels[input.key];

  return key ? t(key) : input.label;
}
