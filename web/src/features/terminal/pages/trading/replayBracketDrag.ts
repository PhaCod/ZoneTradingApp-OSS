import type { ReplaySide } from '../../services/replayBroker.ts';

export type BracketField = 'stopLoss' | 'takeProfit';

export function bracketFieldAt(
  side: ReplaySide,
  entry: number,
  price: number,
): BracketField | null {
  if (price === entry) {
    return null;
  }

  return (price - entry) * (side === 'BUY' ? 1 : -1) > 0 ? 'takeProfit' : 'stopLoss';
}

export function bracketPreviewError({
  field,
  price,
  side,
  reference,
  tickSize,
}: {
  field: BracketField;
  price: number;
  side: ReplaySide;
  reference: number | undefined;
  tickSize: number;
}): string | null {
  if (
    !Number.isFinite(price) ||
    price <= 0 ||
    reference == null ||
    !Number.isFinite(reference)
  ) {
    return 'A valid historical quote is required.';
  }
  const direction = side === 'BUY' ? 1 : -1;
  const distance = (price - reference) * direction;
  const below = (field === 'stopLoss') === (side === 'BUY');
  if ((field === 'takeProfit' ? distance : -distance) < tickSize * 0.5) {
    return `${field === 'stopLoss' ? 'SL' : 'TP'} must be ${below ? 'below' : 'above'} ${side === 'BUY' ? 'Bid' : 'Ask'} / pending entry.`;
  }

  return null;
}
