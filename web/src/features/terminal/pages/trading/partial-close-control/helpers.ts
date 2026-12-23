import type { ReplayInstrument } from '../../../services/replayBroker.ts';
export function partialCloseLots(
  quantity: number,
  percent: number,
  instrument: Pick<ReplayInstrument, 'lotStep' | 'minLot'>,
) {
  const lots = Number(
    (
      Math.floor((quantity * percent) / 100 / instrument.lotStep + 1e-8) *
      instrument.lotStep
    ).toFixed(8),
  );
  const remaining = Number((quantity - lots).toFixed(8));

  return lots >= instrument.minLot - 1e-9 && remaining >= instrument.minLot - 1e-9
    ? lots
    : null;
}

/**
 * Volumes that can be closed while a position stays open (at least one lot step
 * above the minimum is left), as slider notches: the minimum, 25/50/75 % and
 * the largest partial close. Empty when the position cannot be split.
 */
export function partialCloseNotches(
  quantity: number,
  instrument: Pick<ReplayInstrument, 'lotStep' | 'minLot'>,
): number[] {
  const largest = Number(
    (
      Math.floor((quantity - instrument.minLot) / instrument.lotStep + 1e-8) *
      instrument.lotStep
    ).toFixed(8),
  );
  if (largest < instrument.minLot - 1e-9) {
    return [];
  }
  const values = [instrument.minLot, largest];
  for (const percent of [25, 50, 75]) {
    const lots = partialCloseLots(quantity, percent, instrument);
    if (lots != null) {
      values.push(lots);
    }
  }

  return [...new Set(values.map((value) => Number(value.toFixed(8))))].sort(
    (a, b) => a - b,
  );
}

/**
 * Notch label of a close volume: the nominal percentage it was rounded from,
 * the volume itself for the first notch and `last` for the last one.
 */
export function closeNotchLabel(
  value: number,
  index: number,
  count: number,
  total: number,
  last: string,
): string {
  if (index === count - 1) {
    return last;
  }
  const percent = total > 0 ? (value / total) * 100 : 0;
  const nominal = [25, 50, 75].find((item) => Math.abs(item - percent) <= 6);
  if (nominal != null) {
    return `${nominal}%`;
  }

  return index === 0 ? String(value) : `${Math.round(percent)}%`;
}
