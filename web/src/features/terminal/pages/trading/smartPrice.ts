export function adaptivePriceStep(raw: string): number {
  const digits = (raw.trim().split('.')[0] ?? '').replace(/^[+-]/, '').length;
  if (digits <= 2) {
    return 100;
  }
  if (digits === 3) {
    return 1_000;
  }
  if (digits === 4) {
    return 10_000;
  }

  return 10 ** digits;
}

export function normalizePrice(value: number, digits: number, tickSize: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }

  return Number((Math.round(value / tickSize) * tickSize).toFixed(digits));
}

function smartValue(raw: string, current: number, higherPreferred: boolean): number {
  const input = Number(raw.trim());
  if (
    !Number.isFinite(input) ||
    input <= 0 ||
    !Number.isFinite(current) ||
    current <= 0
  ) {
    return 0;
  }
  if (input >= current * 0.3) {
    return input;
  }
  const step = adaptivePriceStep(raw);
  const base = Math.floor(current / step) * step;
  let candidate = base + input;
  if (higherPreferred ? candidate <= current : candidate >= current) {
    candidate += higherPreferred ? step : -step;
  }

  return candidate;
}

export function smartPrice(
  raw: string,
  current: number,
  higherPreferred: boolean,
  digits: number,
  tickSize: number,
): number {
  return normalizePrice(smartValue(raw, current, higherPreferred), digits, tickSize);
}

export function orderPriceInput(
  price: number | null | undefined,
  offset: number,
): string {
  return price == null ? '' : String(Number((price + offset).toFixed(12)));
}

/** Resolve shorthand in chart space, subtract once, then snap to the broker's tick grid. */
export function smartBrokerPrice(
  raw: string,
  brokerReference: number | undefined,
  higherPreferred: boolean,
  digits: number,
  tickSize: number,
  offset: number,
  original?: number | null,
): number {
  if (!raw.trim() || !Number.isFinite(Number(raw))) {
    return 0;
  }
  // Saving an unchanged field must not reinterpret a persisted absolute price as shorthand.
  if (original != null && Number(raw) === Number(orderPriceInput(original, offset))) {
    return original;
  }
  const reference = brokerReference == null ? undefined : brokerReference + offset;
  const displayed =
    reference != null && reference > 0 && Number(raw) > 0
      ? smartValue(raw, reference, higherPreferred)
      : Number(raw);

  return normalizePrice(displayed - offset, digits, tickSize);
}
