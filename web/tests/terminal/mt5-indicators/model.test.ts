import { describe, expect, it } from 'vitest';

import type {
  BridgeInput,
  BridgeObject,
  BridgeTemplate,
} from '../../../src/features/mt5-indicators/model/api.ts';
import { pairDroppedFiles } from '../../../src/features/mt5-indicators/model/importFiles.ts';
import {
  createMt5Instance,
  mt5Minutes,
  mt5TextScale,
  withMt5TextScale,
} from '../../../src/features/mt5-indicators/model/instances.ts';
import { convertObjects } from '../../../src/features/mt5-indicators/model/objects.ts';
import { mt5Outputs } from '../../../src/features/mt5-indicators/model/outputs.ts';
import { mergePayload } from '../../../src/features/mt5-indicators/model/series.ts';
import {
  bgrToHex,
  decodeMt5Text,
  parseSetFile,
  presetValues,
} from '../../../src/features/mt5-indicators/model/setFile.ts';
import { findTradePlans } from '../../../src/features/mt5-indicators/model/tradePlans.ts';

const utf16 = (text: string) => {
  const bytes = new Uint8Array(2 + text.length * 2);
  bytes.set([0xff, 0xfe]);
  for (let index = 0; index < text.length; index++) {
    bytes[2 + index * 2] = text.charCodeAt(index) & 0xff;
    bytes[3 + index * 2] = text.charCodeAt(index) >> 8;
  }

  return bytes.buffer;
};

const input = (name: string, value: string, kind: BridgeInput['kind']): BridgeInput => ({
  name,
  value,
  kind,
  group: '',
});

const line = (n: string, price: number, from = 100, to = 200): BridgeObject => ({
  n,
  t: 2,
  w: 0,
  c: 0,
  s: 0,
  wd: 1,
  bk: 0,
  p: [
    [from, price],
    [to, price],
  ],
});

describe('MT5 presets', () => {
  it('reads UTF-16 .set files and keeps only the indicator inputs, typed', () => {
    const text = decodeMt5Text(
      utf16('; saved\r\nPeriod=21||14||1||50||N\r\nShow=true\r\nUp=255\r\nOther=1\r\n'),
    );
    const preset = parseSetFile(text);
    expect(preset).toEqual({ Period: '21', Show: 'true', Up: '255', Other: '1' });
    expect(
      presetValues(preset, [
        input('Settings', '', 'group'),
        input('Period', '14', 'number'),
        input('Show', 'false', 'bool'),
        input('Up', '0', 'color'),
      ]),
    ).toEqual({ Period: 21, Show: true, Up: '#ff0000' });
    // Before the inputs are known the raw strings are kept for Core to match.
    expect(presetValues(preset, null)).toEqual(preset);
    expect(bgrToHex(0xff8000)).toBe('#0080ff');
    expect(bgrToHex(0xffffffff)).toBeNull();
  });

  it('pairs dropped presets with their indicators by file name', () => {
    const file = (name: string) => new File(['x'], name);
    const { pairs, loose } = pairDroppedFiles([
      file('Trend.ex5'),
      file('Glee.ex5'),
      file('glee.set'),
      file('trend_scalp.set'),
      file('other.set'),
    ]);
    expect(pairs.map((pair) => [pair.indicator.name, pair.preset?.name])).toEqual([
      ['Trend.ex5', 'trend_scalp.set'],
      ['Glee.ex5', 'glee.set'],
    ]);
    expect(loose.map((item) => item.name)).toEqual(['other.set']);
    // One indicator takes any preset dropped with it.
    expect(
      pairDroppedFiles([file('A.ex5'), file('preset.set')]).pairs[0]!.preset?.name,
    ).toBe('preset.set');
  });

  it('maps chart timeframes to MT5 periods', () => {
    expect(mt5Minutes(60)).toBe(1);
    expect(mt5Minutes(14400)).toBe(240);
    expect(mt5Minutes(30)).toBeNull();
    expect(mt5Minutes(30 * 86400)).toBe(43200);
  });
});

const template: BridgeTemplate = {
  window: 0,
  plots: [
    {
      title: 'Fast',
      draw: 'line',
      style: 'solid',
      width: 2,
      colors: ['#ff0000'],
      arrow: null,
      shift: 0,
    },
  ],
  levels: [],
  inputs: [],
};

describe('MT5 snapshots', () => {
  it('applies tail deltas and asks for a full read when they no longer line up', () => {
    const full = mergePayload(null, {
      id: 's',
      state: 'running',
      seq: 1,
      full: true,
      window: 0,
      times: [1, 2, 3],
      buffers: [[10, 11, 12]],
      template,
    })!;
    const next = mergePayload(full, {
      id: 's',
      state: 'running',
      seq: 2,
      start: 2,
      first: 1,
      times: [3, 4],
      buffers: [[13, 14]],
    })!;
    expect(next.times).toEqual([1, 2, 3, 4]);
    expect(next.buffers[0]).toEqual([10, 11, 13, 14]);
    // The window moved by one bar: the kept part starts at time 2.
    const shifted = mergePayload(next, {
      id: 's',
      state: 'running',
      seq: 3,
      start: 3,
      first: 2,
      times: [5],
      buffers: [[15]],
    })!;
    expect(shifted.times).toEqual([2, 3, 4, 5]);
    expect(
      mergePayload(next, {
        id: 's',
        state: 'running',
        seq: 4,
        start: 2,
        first: 99,
        times: [5],
        buffers: [[15]],
      }),
    ).toBeNull();
  });

  it('renders buffers on chart bars and hides values after the replay cursor', () => {
    const series = mergePayload(null, {
      id: 's',
      state: 'running',
      seq: 1,
      full: true,
      window: 0,
      times: [60, 120, 180],
      buffers: [[1.5, null, 1.7]],
      template,
    })!;
    const bars = {
      t: [60, 120, 180],
      o: [1, 1, 1],
      h: [2, 2, 2],
      l: [1, 1, 1],
      c: [1, 1, 1],
      v: [0, 0, 0],
    };
    const render = mt5Outputs(series, bars, { cursor: 120, digits: 2, skip: new Set() });
    expect(render.overlay).toBe(true);
    const plot = (render.outputs.plots as { values: ArrayLike<number> }[])[0]!;
    expect(Array.from(plot.values)).toEqual([1.5, NaN, NaN]);
  });
});

describe('MT5 trade plans', () => {
  it('recognises GLEE plan lines', () => {
    const plans = findTradePlans([
      line('GLEE_AF_I2_PLAN_E_14', 2000),
      line('GLEE_AF_I2_PLAN_S_14', 1990),
      line('GLEE_AF_I2_PLAN_T1_14', 2010),
      line('GLEE_AF_I2_PLAN_T2_14', 2025),
      line('GLEE_AF_I2_PLAN_R_14_1', 2000),
    ]);
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      side: 'long',
      entry: 2000,
      stop: 1990,
      target: 2025,
    });
    expect(plans[0]!.targets).toContain(2010);
    expect(plans[0]!.names).toContain('GLEE_AF_I2_PLAN_T1_14');
  });

  it('recognises ICT stop/target legs and skips ambiguous signal markers', () => {
    const plans = findTradePlans([
      line('PO3_R_slH_7', 1.1, 100, 100),
      line('PO3_R_slL_7', 1.1, 100, 200),
      line('PO3_R_tpH_7', 1.05, 100, 100),
      line('PO3_R_tpL_7', 1.05, 100, 200),
      { ...line('PO3_S_7_SL', 1.1), t: 100 },
    ]);
    expect(plans.every((plan) => plan.side === 'short')).toBe(true);
    expect(plans.some((plan) => plan.names.includes('PO3_S_7_SL'))).toBe(false);
  });
});

describe('MT5 text size', () => {
  it('scales object texts and stores the size on the instance style', () => {
    const text: BridgeObject = { ...line('Note', 2000), t: 101, tx: 'Hi', fs: 9 };
    const size = (scale?: number) =>
      convertObjects(
        [text],
        0,
        { barTimes: [0, 60_000], digits: 2, textScale: scale },
        new Set(),
      ).labels[0]!.size;
    expect(size()).toBe(12);
    expect(size(2)).toBe(24);
    const instance = createMt5Instance({ id: 'aaaaaaaaaaaaaaaa', name: 'X' });
    expect(mt5TextScale(instance)).toBe(1);
    const bigger = withMt5TextScale(instance, 1.5);
    expect(mt5TextScale(bigger)).toBe(1.5);
    expect(mt5TextScale({ ...instance, style: { textScale: 99 } })).toBe(3);
    expect(withMt5TextScale(bigger, 1).style).toEqual({});
  });
});
