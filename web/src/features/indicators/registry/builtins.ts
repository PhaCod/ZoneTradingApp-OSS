import {
  sma,
  ema,
  rsi,
  macd,
  atr,
  stochastic,
  vwap,
  bollingerBands,
} from '../calculations.ts';
import type { IndicatorDefinition, IndicatorInput } from './types.ts';
import type { JsonObject } from '../../../shared/types/json.ts';
import type { IndicatorPoint } from '../contracts.ts';

const period = (defaultValue: number): IndicatorInput => ({
  key: 'period',
  label: 'Period',
  kind: 'number',
  defaultValue,
  min: 1,
  max: 10000,
});
const number = (inputs: JsonObject, key: string, fallback: number) =>
  typeof inputs[key] === 'number' && Number.isFinite(inputs[key])
    ? Math.max(1, Math.min(10000, Math.round(inputs[key])))
    : fallback;
const color = (style: JsonObject, key: string, fallback: string) =>
  typeof style[key] === 'string' && /^#[\da-f]{6}$/i.test(style[key])
    ? style[key]
    : fallback;
const plot = (
  id: string,
  points: readonly IndicatorPoint[],
  style: JsonObject,
  fallback: string,
) => ({
  id,
  label: id,
  points,
  color: color(style, id === 'signal' ? 'signalColor' : 'color', fallback),
  lineWidth: Math.max(
    1,
    Math.min(4, typeof style.lineWidth === 'number' ? Math.round(style.lineWidth) : 1),
  ) as 1 | 2 | 3 | 4,
});

export const builtinIndicators: readonly IndicatorDefinition[] = [
  {
    id: 'builtin.sma',
    name: 'SMA',
    version: 1,
    placement: 'overlay',
    inputs: [period(20)],
    calculate: (bars, inputs, style) => [
      plot('SMA', sma([...bars], number(inputs, 'period', 20)), style, '#006fee'),
    ],
  },
  {
    id: 'builtin.ema',
    name: 'EMA',
    version: 1,
    placement: 'overlay',
    inputs: [period(50)],
    calculate: (bars, inputs, style) => [
      plot('EMA', ema([...bars], number(inputs, 'period', 50)), style, '#f59e0b'),
    ],
  },
  {
    id: 'builtin.vwap',
    name: 'VWAP',
    version: 1,
    placement: 'overlay',
    inputs: [],
    calculate: (bars, _inputs, style) => [
      plot('VWAP', vwap([...bars]), style, '#a855f7'),
    ],
  },
  {
    id: 'builtin.bollinger',
    name: 'Bollinger Bands',
    nameKey: 'indicatorBollingerBands',
    version: 1,
    placement: 'overlay',
    inputs: [
      period(20),
      {
        key: 'deviations',
        label: 'Deviations',
        kind: 'number',
        defaultValue: 2,
        min: 1,
        max: 20,
      },
    ],
    calculate: (bars, inputs, style) =>
      Object.entries(
        bollingerBands(
          [...bars],
          number(inputs, 'period', 20),
          number(inputs, 'deviations', 2),
        ),
      ).map(([id, points]) => plot(id, points, style, '#14b8a6')),
  },
  {
    id: 'builtin.rsi',
    name: 'RSI',
    version: 1,
    placement: 'oscillator',
    inputs: [period(14)],
    calculate: (bars, inputs, style) => [
      plot('RSI', rsi([...bars], number(inputs, 'period', 14)), style, '#a855f7'),
    ],
  },
  {
    id: 'builtin.atr',
    name: 'ATR',
    version: 1,
    placement: 'oscillator',
    inputs: [period(14)],
    calculate: (bars, inputs, style) => [
      plot('ATR', atr([...bars], number(inputs, 'period', 14)), style, '#f59e0b'),
    ],
  },
  {
    id: 'builtin.macd',
    name: 'MACD',
    version: 1,
    placement: 'oscillator',
    inputs: [
      { ...period(12), key: 'fast', label: 'Fast period' },
      { ...period(26), key: 'slow', label: 'Slow period' },
      { ...period(9), key: 'signal', label: 'Signal period' },
    ],
    calculate: (bars, inputs, style) =>
      Object.entries(
        macd(
          [...bars],
          number(inputs, 'fast', 12),
          number(inputs, 'slow', 26),
          number(inputs, 'signal', 9),
        ),
      ).map(([id, points], index) =>
        plot(id, points, style, ['#006fee', '#f59e0b', '#14b8a6'][index]!),
      ),
  },
  {
    id: 'builtin.stochastic',
    name: 'Stochastic',
    version: 1,
    placement: 'oscillator',
    inputs: [period(14), { ...period(3), key: 'smoothing', label: 'Smoothing' }],
    calculate: (bars, inputs, style) =>
      Object.entries(
        stochastic(
          [...bars],
          number(inputs, 'period', 14),
          number(inputs, 'smoothing', 3),
        ),
      ).map(([id, points], index) =>
        plot(id, points, style, index ? '#f59e0b' : '#006fee'),
      ),
  },
];
