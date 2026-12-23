import { createUuid } from '../../lib/createUuid.ts';
import type { PartialTakeProfit, ReplayOrder } from '../../services/replayBroker.ts';
export type TargetChanges = {
  takeProfit?: number | null;
  partialTakeProfits?: PartialTakeProfit[];
};
export function remainingTargetLots(item: ReplayOrder, partialId?: string) {
  if (partialId) {
    return (
      item.partialTakeProfits?.find((target) => target.id === partialId)?.quantity ?? 0
    );
  }

  return Number(
    (
      item.quantity -
      (item.partialTakeProfits ?? []).reduce((sum, target) => sum + target.quantity, 0)
    ).toFixed(8),
  );
}
export function addTargetAt(item: ReplayOrder, price: number): TargetChanges {
  const targets = item.partialTakeProfits ?? [];
  const available = remainingTargetLots(item);
  const sign = item.side === 'BUY' ? 1 : -1;
  if (available < item.instrument.minLot - 1e-9) {
    throw new Error('Reduce an existing TP allocation before adding another TP.');
  }
  if (
    item.takeProfit == null &&
    targets.every((target) => (price - target.price) * sign > 0)
  ) {
    return { takeProfit: price };
  }
  const half = Number(
    (
      Math.floor(available / 2 / item.instrument.lotStep + 1e-8) * item.instrument.lotStep
    ).toFixed(8),
  );
  if (
    half < item.instrument.minLot - 1e-9 ||
    available - half < item.instrument.minLot - 1e-9
  ) {
    throw new Error('Position volume is too small for another TP.');
  }
  if (item.takeProfit != null && (price - item.takeProfit) * sign > 0) {
    return {
      takeProfit: price,
      partialTakeProfits: [
        ...targets,
        { id: createUuid(), price: item.takeProfit, quantity: half },
      ],
    };
  }

  return {
    partialTakeProfits: [...targets, { id: createUuid(), price, quantity: half }],
  };
}
export function configureTarget(
  item: ReplayOrder,
  price: number,
  quantity: number,
  partialId?: string,
): TargetChanges {
  if (partialId) {
    return {
      partialTakeProfits: (item.partialTakeProfits ?? []).map((target) =>
        target.id === partialId ? { ...target, price, quantity } : target,
      ),
    };
  }
  const remaining = remainingTargetLots(item);
  if (Math.abs(quantity - remaining) < 1e-8) {
    return { takeProfit: price };
  }

  return {
    takeProfit: null,
    partialTakeProfits: [
      ...(item.partialTakeProfits ?? []),
      { id: createUuid(), price, quantity },
    ],
  };
}
export function targetQuantity(
  value: number,
  mode: 'percent' | 'lots',
  item: ReplayOrder,
) {
  const lots = mode === 'lots' ? value : (item.quantity * value) / 100;

  return Number(
    (Math.floor(lots / item.instrument.lotStep + 1e-8) * item.instrument.lotStep).toFixed(
      8,
    ),
  );
}
export function projectedTradePnl(
  item: ReplayOrder & { entryPrice?: number },
  price: number,
  quantity = item.quantity,
) {
  return (
    (price - (item.entryPrice ?? item.price ?? price)) *
    (item.side === 'BUY' ? 1 : -1) *
    quantity *
    item.instrument.valuePerPrice
  );
}
