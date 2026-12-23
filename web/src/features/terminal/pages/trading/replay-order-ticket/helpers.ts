import { type ReplayInstrument } from '../../../services/replayBroker.ts';
import type { Symbol } from '../../../services/schemas.ts';
export function replayInstrument(
  info: Symbol | undefined,
  symbol?: string,
): ReplayInstrument | undefined {
  if (!info || !(info.tickSize > 0)) {
    return;
  }
  const valuePerPrice =
    info.tickValue > 0 ? info.tickValue / info.tickSize : info.contractSize;
  if (!(valuePerPrice > 0)) {
    return;
  }

  return {
    symbol: symbol ?? info.name,
    tickSize: info.tickSize,
    valuePerPrice,
    minLot: info.volumeMin ?? 0.01,
    maxLot: info.volumeMax ?? 1000,
    lotStep: info.volumeStep ?? 0.01,
  };
}
