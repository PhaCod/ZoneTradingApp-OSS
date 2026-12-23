import type { DrawingLine } from '../../../pages/trading/constants.ts';
import type { PositionCandle } from './types.ts';

export interface PositionProgress {
  filled: boolean;
  exit: 'target' | 'stop' | null;
  price: number | null;
  time: number | null;
}

/**
 * Replay the bars inside the tool's horizontal span only. Intrabar ordering is
 * approximated by visiting the nearer extreme from the open first, as chart
 * backtests commonly do when tick data is unavailable.
 */
export function assessPosition(
  drawing: DrawingLine,
  candles: readonly PositionCandle[],
): PositionProgress {
  const notFilled: PositionProgress = {
    filled: false,
    exit: null,
    price: null,
    time: null,
  };
  if (drawing.type !== 'position' || drawing.time == null || drawing.time2 == null) {
    return notFilled;
  }
  const start = Math.min(drawing.time, drawing.time2);
  const end = drawing.extendFromCurrent
    ? candles.reduce((latest, bar) => Math.max(latest, bar.time), start)
    : Math.max(drawing.time, drawing.time2);
  const bars = candles
    .filter((bar) => bar.time >= start && bar.time <= end)
    .sort((a, b) => a.time - b.time);
  const isLong = drawing.side !== 'short';
  let filled = false;
  for (const bar of bars) {
    if (filled) {
      const gapExit =
        (isLong && drawing.stopPrice != null && bar.open <= drawing.stopPrice) ||
        (!isLong && drawing.stopPrice != null && bar.open >= drawing.stopPrice)
          ? 'stop'
          : (isLong && drawing.targetPrice != null && bar.open >= drawing.targetPrice) ||
              (!isLong && drawing.targetPrice != null && bar.open <= drawing.targetPrice)
            ? 'target'
            : null;
      if (gapExit) {
        return { filled: true, exit: gapExit, price: bar.open, time: bar.time };
      }
    }
    const path =
      Math.abs(bar.open - bar.high) < Math.abs(bar.open - bar.low)
        ? [bar.open, bar.high, bar.low, bar.close]
        : [bar.open, bar.low, bar.high, bar.close];
    for (let i = 1; i < path.length; i++) {
      const from = path[i - 1]!;
      const to = path[i]!;
      if (!filled && spansPrice(from, to, drawing.price)) {
        filled = true;
        const exit = firstExit(drawing, drawing.price, to, isLong);
        if (exit) {
          return { filled: true, exit: exit.kind, price: exit.price, time: bar.time };
        }
      } else if (filled) {
        const exit = firstExit(drawing, from, to, isLong);
        if (exit) {
          return { filled: true, exit: exit.kind, price: exit.price, time: bar.time };
        }
      }
    }
  }
  if (!filled) {
    return notFilled;
  }
  const last = bars[bars.length - 1];

  return {
    filled: true,
    exit: null,
    price: last?.close ?? null,
    time: last?.time ?? null,
  };
}

function spansPrice(from: number, to: number, price: number): boolean {
  return price >= Math.min(from, to) && price <= Math.max(from, to);
}

function firstExit(
  drawing: DrawingLine,
  from: number,
  to: number,
  isLong: boolean,
): { kind: 'target' | 'stop'; price: number } | null {
  const levels = [
    drawing.targetPrice == null
      ? null
      : { kind: 'target' as const, price: drawing.targetPrice },
    drawing.stopPrice == null
      ? null
      : { kind: 'stop' as const, price: drawing.stopPrice },
  ].filter(
    (level): level is { kind: 'target' | 'stop'; price: number } =>
      level != null &&
      (level.kind === 'target'
        ? isLong
          ? level.price > drawing.price
          : level.price < drawing.price
        : isLong
          ? level.price < drawing.price
          : level.price > drawing.price),
  );
  const hit = levels
    .filter((level) => spansPrice(from, to, level.price))
    .sort((a, b) => Math.abs(a.price - from) - Math.abs(b.price - from))[0];

  return hit ?? null;
}

export function normalizePosition(drawing: DrawingLine): DrawingLine {
  if (drawing.type !== 'position') {
    return drawing;
  }
  const minimumGap =
    drawing.tickSize != null && Number.isFinite(drawing.tickSize) && drawing.tickSize > 0
      ? drawing.tickSize
      : Number.EPSILON * Math.max(1, Math.abs(drawing.price));
  const isLong = drawing.side !== 'short';
  const stopPrice =
    drawing.stopPrice == null
      ? undefined
      : isLong
        ? Math.min(drawing.stopPrice, drawing.price - minimumGap)
        : Math.max(drawing.stopPrice, drawing.price + minimumGap);
  let targetPrice =
    drawing.targetPrice == null
      ? undefined
      : isLong
        ? Math.max(drawing.targetPrice, drawing.price + minimumGap)
        : Math.min(drawing.targetPrice, drawing.price - minimumGap);
  if (drawing.lockRiskReward && stopPrice != null) {
    const ratio = Number.isFinite(drawing.rewardRiskRatio)
      ? Math.max(0.01, drawing.rewardRiskRatio!)
      : 2;
    targetPrice =
      drawing.price + (isLong ? 1 : -1) * Math.abs(drawing.price - stopPrice) * ratio;
  }

  return { ...drawing, stopPrice, targetPrice };
}

export function movePositionEntry(drawing: DrawingLine, price: number): DrawingLine {
  const delta = price - drawing.price;

  return normalizePosition({
    ...drawing,
    price,
    stopPrice: drawing.stopPrice == null ? undefined : drawing.stopPrice + delta,
    targetPrice: drawing.targetPrice == null ? undefined : drawing.targetPrice + delta,
  });
}

/** All edits use one path so entry, side and locked R/R behave identically in
 * the settings dialog and when dragging handles on the chart. */
export function updatePosition(
  drawing: DrawingLine,
  patch: Partial<DrawingLine>,
): DrawingLine {
  const next = { ...drawing, ...patch };
  const sign = next.side === 'short' ? -1 : 1;
  if (patch.side != null && patch.side !== drawing.side) {
    if (
      next.positionSettings &&
      ['Long', 'Short'].includes(next.positionSettings.entryLabel)
    ) {
      next.positionSettings = {
        ...next.positionSettings,
        entryLabel: patch.side === 'short' ? 'Short' : 'Long',
      };
    }
    next.stopPrice =
      next.price - sign * Math.abs(drawing.price - (drawing.stopPrice ?? drawing.price));
    next.targetPrice =
      next.price +
      sign * Math.abs((drawing.targetPrice ?? drawing.price) - drawing.price);
  } else if (patch.price != null && patch.price !== drawing.price) {
    const delta = patch.price - drawing.price;
    next.stopPrice =
      patch.stopPrice ??
      (drawing.stopPrice == null ? undefined : drawing.stopPrice + delta);
    next.targetPrice =
      patch.targetPrice ??
      (drawing.targetPrice == null ? undefined : drawing.targetPrice + delta);
  }
  if (next.lockRiskReward && patch.targetPrice != null && patch.stopPrice == null) {
    const ratio = Number.isFinite(next.rewardRiskRatio)
      ? Math.max(0.01, next.rewardRiskRatio!)
      : 2;
    next.stopPrice =
      next.price -
      (sign * Math.max(Math.abs(patch.targetPrice - next.price), next.tickSize ?? 0.01)) /
        ratio;
  }

  return normalizePosition(next);
}

export interface PositionMetrics {
  account: number;
  riskBudget: number;
  quantity: number;
  riskQuantity: number;
  marginQuantity: number;
  marginLimited: boolean;
  stopDistance: number;
  targetDistance: number;
  grossRisk: number;
  grossReward: number;
  costs: number;
  risk: number;
  reward: number;
  rewardRisk: number;
  netRewardRisk: number;
  margin: number;
  notional: number;
  balanceAtStop: number;
  balanceAtTarget: number;
  pnlAt: (price: number) => number;
}
const nonNegative = (v: number | undefined, fallback: number) =>
  v != null && Number.isFinite(v) ? Math.max(0, v) : fallback;
export function positionMetrics(
  drawing: DrawingLine,
  accountEquity = 0,
): PositionMetrics {
  const account = nonNegative(drawing.accountSize, nonNegative(accountEquity, 0));
  const units = Math.max(Number.EPSILON, nonNegative(drawing.lotSize, 1));
  const point = Math.max(Number.EPSILON, nonNegative(drawing.pointValue, 1));
  const multiplier = units * point;
  const stopDistance = Math.abs(drawing.price - (drawing.stopPrice ?? drawing.price));
  const targetDistance = Math.abs((drawing.targetPrice ?? drawing.price) - drawing.price);
  const feesPerLot =
    nonNegative(drawing.commissionPerLot, 0) +
    2 *
      nonNegative(drawing.slippageTicks, 0) *
      nonNegative(drawing.tickSize, 0.01) *
      multiplier;
  const riskPerLot = stopDistance * multiplier + feesPerLot;
  const riskBudget =
    drawing.riskMode === 'cash'
      ? nonNegative(drawing.riskAmount, 100)
      : (account * nonNegative(drawing.riskPct, 1)) / 100;
  const riskQuantity = riskPerLot > 0 && stopDistance > 0 ? riskBudget / riskPerLot : 0;
  const notionalPerLot = Math.abs(drawing.price) * multiplier;
  const leverage = Math.max(1, nonNegative(drawing.leverage, 1));
  const marginQuantity = notionalPerLot > 0 ? (account * leverage) / notionalPerLot : 0;
  const requested =
    drawing.riskMode === 'quantity' ? nonNegative(drawing.quantity, 1) : riskQuantity;
  const precision = Math.round(
    Math.max(0, Math.min(8, nonNegative(drawing.quantityPrecision, 2))),
  );
  const rawStep = Math.max(1e-8, nonNegative(drawing.quantityStep, 0.01));
  const stepUnits = Math.round(rawStep * 1e8);
  const precisionUnits = 10 ** (8 - precision);
  let a = stepUnits;
  let b = precisionUnits;
  while (b > 0) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  // Common quantum must satisfy both broker step and displayed precision;
  // e.g. a 0.025 step with two decimal places can represent 0.05, not 0.03.
  const step = Number.isSafeInteger(stepUnits)
    ? ((stepUnits / a) * precisionUnits) / 1e8
    : Infinity;
  const cap = Math.min(requested, marginQuantity);
  // Round down; rounding to nearest can silently exceed the risk budget.
  let quantity =
    Number.isFinite(step) && Number.isFinite(cap)
      ? Number((Math.floor(cap / step + 1e-10) * step).toFixed(precision))
      : 0;
  if (quantity > cap + 1e-9) {
    quantity = Math.max(0, Number((quantity - step).toFixed(precision)));
  }
  const grossRisk = quantity * stopDistance * multiplier;
  const grossReward = quantity * targetDistance * multiplier;
  const costs = quantity * feesPerLot;
  const risk = grossRisk + costs;
  const reward = grossReward - costs;

  return {
    account,
    riskBudget,
    quantity,
    riskQuantity,
    marginQuantity,
    marginLimited: requested > marginQuantity + 1e-9,
    stopDistance,
    targetDistance,
    grossRisk,
    grossReward,
    costs,
    risk,
    reward,
    rewardRisk: stopDistance > 0 ? targetDistance / stopDistance : 0,
    netRewardRisk: risk > 0 ? reward / risk : 0,
    margin: (quantity * notionalPerLot) / leverage,
    notional: quantity * notionalPerLot,
    balanceAtStop: account - risk,
    balanceAtTarget: account + reward,
    pnlAt: (price) =>
      (price - drawing.price) *
        (drawing.side === 'short' ? -1 : 1) *
        quantity *
        multiplier -
      costs,
  };
}
