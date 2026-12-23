import { describe, expect, it } from 'vitest';
import type { DrawingLine } from '../../../../../src/features/terminal/pages/trading/constants.ts';
import {
  assessPosition,
  positionMetrics,
  updatePosition,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/position.ts';
import {
  exportPositionStyle,
  getPositionSettings,
  importPositionStyle,
  positionPreset,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/positionSettings.ts';
import type { PositionCandle } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/types.ts';

const longPosition: DrawingLine = {
  id: 'position',
  type: 'position',
  side: 'long',
  price: 100,
  stopPrice: 90,
  targetPrice: 120,
  time: 100,
  time2: 200,
  color: '#089981',
};

const candle = (
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
): PositionCandle => ({ time, open, high, low, close });

describe('assessPosition', () => {
  it('evaluates through the current replay bar while following, without changing stored anchors', () => {
    const bars = [candle(180, 101, 102, 99, 101), candle(210, 101, 103, 89, 92)];
    const extended = { ...longPosition, extendFromCurrent: true };
    expect(assessPosition(extended, bars)).toMatchObject({ exit: 'stop', time: 210 });
    expect(assessPosition(extended, bars.slice(0, 1))).toMatchObject({
      exit: null,
      time: 180,
    });
    expect(extended.time2).toBe(200);
  });
  it('does not count entry or exits beyond the drawn time range', () => {
    const result = assessPosition(longPosition, [
      candle(110, 105, 108, 102, 104),
      candle(180, 100, 102, 95, 101),
      candle(210, 95, 96, 85, 88),
    ]);

    expect(result).toEqual({ filled: true, exit: null, price: 101, time: 180 });
  });

  it('reports a target reached after entry is filled inside the drawing range', () => {
    const result = assessPosition(longPosition, [
      candle(110, 105, 108, 99, 104),
      candle(150, 104, 121, 103, 118),
    ]);

    expect(result).toEqual({ filled: true, exit: 'target', price: 120, time: 150 });
  });

  it('reports a stop reached inside the drawing range', () => {
    const result = assessPosition(longPosition, [
      candle(110, 105, 108, 99, 104),
      candle(150, 104, 105, 89, 92),
    ]);

    expect(result).toEqual({ filled: true, exit: 'stop', price: 90, time: 150 });
  });

  it('keeps an unfilled order unfilled even when later candles cross its levels', () => {
    const result = assessPosition(longPosition, [
      candle(110, 105, 108, 102, 104),
      candle(210, 100, 121, 89, 110),
    ]);

    expect(result).toEqual({ filled: false, exit: null, price: null, time: null });
  });
});

describe('position inputs and sizing', () => {
  it('preserves distances when moving entry and mirrors them when switching direction', () => {
    const shifted = updatePosition(longPosition, { price: 150 });
    expect(shifted).toMatchObject({ price: 150, stopPrice: 140, targetPrice: 170 });
    const short = updatePosition(shifted, { side: 'short' });
    expect(short).toMatchObject({ stopPrice: 160, targetPrice: 130 });
  });
  it.each(['long', 'short'] as const)(
    'keeps locked R/R while editing either bracket for %s',
    (side) => {
      const sign = side === 'long' ? 1 : -1;
      const d = {
        ...updatePosition(longPosition, { side }),
        lockRiskReward: true,
        rewardRiskRatio: 3,
      };
      const stop = updatePosition(d, { stopPrice: 100 - sign * 5 });
      expect(stop.targetPrice).toBe(100 + sign * 15);
      const target = updatePosition(stop, { targetPrice: 100 + sign * 30 });
      expect(target.stopPrice).toBe(100 - sign * 10);
      expect(positionMetrics(target).rewardRisk).toBe(3);
    },
  );
  it('sizes against risk including round-trip fees and slippage, then rounds down', () => {
    const m = positionMetrics({
      ...longPosition,
      accountSize: 10000,
      riskPct: 1,
      lotSize: 10,
      pointValue: 2,
      commissionPerLot: 3,
      slippageTicks: 2,
      tickSize: 0.5,
      leverage: 10,
    });
    // Risk per lot = 10*10*2 + 3 + 2*2*.5*10*2 = 243.
    expect(m.quantity).toBe(0.41);
    expect(m.costs).toBeCloseTo(17.63);
    expect(m.risk).toBeCloseTo(99.63);
    expect(m.reward).toBeCloseTo(146.37);
    expect(m.pnlAt(120)).toBeCloseTo(m.reward);
    expect(m.pnlAt(90)).toBeCloseTo(-m.risk);
    expect(m.margin).toBeCloseTo(82);
  });
  it('respects available margin in fixed quantity mode and accounts for short P&L', () => {
    const m = positionMetrics({
      ...updatePosition(longPosition, { side: 'short' }),
      accountSize: 100,
      riskMode: 'quantity',
      quantity: 20,
      leverage: 2,
    });
    expect(m.quantity).toBe(2);
    expect(m.marginLimited).toBe(true);
    expect(m.margin).toBe(100);
    expect(m.pnlAt(80)).toBe(40);
    expect(m.pnlAt(110)).toBe(-20);
  });
  it('uses cash risk or live equity and never rounds up beyond either sizing constraint', () => {
    expect(
      positionMetrics({ ...longPosition, riskMode: 'cash', riskAmount: 55 }, 10000)
        .quantity,
    ).toBe(5.5);
    const m = positionMetrics(
      { ...longPosition, riskPct: 1, quantityStep: 0.025, quantityPrecision: 2 },
      1025,
    );
    expect(m.quantity).toBe(1);
    expect(m.risk).toBeLessThanOrEqual(m.riskBudget);
    for (const quantityStep of [0, -1, NaN, Infinity, 1e20]) {
      const metric = positionMetrics({
        ...longPosition,
        accountSize: 1000,
        quantityStep,
      });
      expect(Number.isFinite(metric.quantity)).toBe(true);
      expect(metric.risk).toBeLessThanOrEqual(metric.riskBudget);
    }
  });
  it('round-trips only appearance and normalizes imported styles', () => {
    const styled = {
      ...longPosition,
      ...positionPreset('ocean', longPosition),
      accountSize: 99999,
      riskPct: 5,
    };
    const json = exportPositionStyle(styled);
    const raw = JSON.parse(json);
    expect(raw).not.toHaveProperty('price');
    expect(raw).not.toHaveProperty('accountSize');
    raw.settings.profitOpacity = 99;
    raw.settings.fontSize = -5;
    raw.settings.restrictTimeframes = true;
    raw.settings.timeframes = ['1m'];
    const restored = importPositionStyle(JSON.stringify(raw), longPosition);
    expect(restored).not.toHaveProperty('time');
    expect(restored).not.toHaveProperty('riskPct');
    expect(getPositionSettings({ ...longPosition, ...restored })).toMatchObject({
      profitOpacity: 1,
      fontSize: 6,
      restrictTimeframes: false,
      timeframes: [],
    });
    expect(() => importPositionStyle('{}', longPosition)).toThrow();
  });
});
