import { describe, expect, it } from 'vitest';
import {
  canonical,
  rebaseDrawings,
} from '../../../../../src/features/account-drawings/model.ts';
import {
  buildExtraDrawing,
  extraGeometry,
  type GeoCtx,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extraTools.ts';
import { defineToolOptions } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/options.ts';
import { FIXED_RANGE_VOLUME_PROFILE_OPTIONS } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/settings/volume.settings.ts';
import { profileRows } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/volume.ts';
import type { DrawingLine } from '../../../../../src/features/terminal/pages/trading/constants.ts';
import {
  captureDrawingTemplateStyle,
  drawingTemplatePatch,
  pickStyle,
} from '../../../../../src/features/terminal/pages/trading/drawingStyles.ts';
import {
  createLayout,
  decodeLayout,
} from '../../../../../src/features/workspaces/model.ts';

const OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Inputs',
      options: [
        { kind: 'toggle', key: 'show', label: 'Show', default: true },
        {
          kind: 'number',
          key: 'rows',
          label: 'Rows',
          default: 24,
          min: 1,
          max: 100,
          integer: true,
        },
        {
          kind: 'select',
          key: 'mode',
          label: 'Mode',
          default: 'a',
          options: [
            { value: 'a', label: 'A' },
            { value: 'b', label: 'B' },
          ],
        },
        {
          kind: 'color',
          key: 'area',
          label: 'Area',
          default: { color: '#2962ff', opacity: 0.3 },
        },
        {
          kind: 'line',
          key: 'poc',
          label: 'POC',
          default: { color: '#f23645', width: 1, style: 'solid' },
        },
        {
          kind: 'toggle-line',
          key: 'median',
          label: 'Median',
          default: { enabled: false, color: '#787b86', width: 1, style: 'dashed' },
        },
        {
          kind: 'levels',
          key: 'levels',
          label: 'Level',
          default: [
            { value: 0.5, color: '#ff9800', enabled: true },
            { value: 1, color: '#4caf50', enabled: false },
          ],
          maxItems: 3,
        },
        { kind: 'text', key: 'label', label: 'Label', default: 'VP', maxLength: 4 },
      ],
    },
  ],
});

const holder = (toolOptions?: Record<string, unknown>) => ({ toolOptions });

describe('defineToolOptions', () => {
  it('returns defaults for drawings without stored options', () => {
    const values = OPTIONS.read(holder());
    expect(values).toEqual(OPTIONS.defaults());
    expect(values.rows).toBe(24);
    expect(values.mode).toBe('a');
    expect(values.levels).toHaveLength(2);
    // Defaults are copies; mutating them never changes the schema.
    values.levels[0]!.value = 99;
    expect(OPTIONS.defaults().levels[0]!.value).toBe(0.5);
  });

  it('validates stored values and falls back per field', () => {
    const values = OPTIONS.read(
      holder({
        show: 'yes',
        rows: 250.6,
        mode: 'z',
        area: { color: 'not-a-color', opacity: 3 },
        poc: { color: '#00ff00', width: Number.NaN, style: 'wavy' },
        median: { enabled: true },
        levels: [
          { value: 2, color: '#123456' },
          { value: 'x' },
          null,
          { value: 3, color: 'bad', enabled: false },
          { value: 4 },
          { value: 5 },
        ],
        label: 'Volume',
      }),
    );
    expect(values).toEqual({
      show: true,
      rows: 100,
      mode: 'a',
      area: { color: '#2962ff', opacity: 1 },
      poc: { color: '#00ff00', width: 1, style: 'solid' },
      median: { enabled: true, color: '#787b86', width: 1, style: 'dashed' },
      levels: [
        { value: 2, color: '#123456', enabled: true },
        { value: 3, color: '#4caf50', enabled: false },
        { value: 4, color: '#787b86', enabled: true },
      ],
      label: 'Volu',
    });
    expect(OPTIONS.read(holder({ rows: 12.4, mode: 'b' }))).toMatchObject({
      rows: 12,
      mode: 'b',
    });
    expect(OPTIONS.read(holder({ levels: 'none' })).levels).toEqual(
      OPTIONS.defaults().levels,
    );
  });

  it('patches and resets without losing unknown keys', () => {
    const stored = { future: { kept: true }, rows: 10 };
    const patched = OPTIONS.patch(holder(stored), { mode: 'b' });
    expect(patched.toolOptions).toEqual({ future: { kept: true }, rows: 10, mode: 'b' });
    expect(stored).toEqual({ future: { kept: true }, rows: 10 });
    expect(OPTIONS.read(patched)).toMatchObject({ rows: 10, mode: 'b' });
    expect(OPTIONS.reset(patched).toolOptions).toEqual({ future: { kept: true } });
    expect(OPTIONS.reset(holder({ rows: 3 })).toolOptions).toBeUndefined();
  });

  it('rejects duplicate option keys', () => {
    expect(() =>
      defineToolOptions({
        sections: [
          {
            title: 'A',
            options: [
              { kind: 'toggle', key: 'x', label: 'X', default: true },
              { kind: 'toggle', key: 'x', label: 'Y', default: false },
            ],
          },
        ],
      }),
    ).toThrow();
  });
});

const g: GeoCtx = {
  width: 800,
  height: 500,
  distance: (value) => value.toFixed(2),
  price: (value) => value.toFixed(2),
  bars: (from, to) => (to - from) / 60,
  priceToY: (price) => 500 - price,
  closes: () => [],
  candles: (from, to) =>
    Array.from({ length: Math.floor((Math.min(to, 1800) - from) / 60) + 1 }, (_, i) => ({
      x: 100 + i * 10,
      time: from + i * 60,
      open: 200 + i,
      high: 210 + i,
      low: 190 + i,
      close: 200 + i + (i % 2 ? 4 : -4),
      volume: 100 + i * 10,
    })),
  priceOffset: 0,
  minMove: 0.5,
};
const anchors = { a: { x: 100, y: 300 }, b: { x: 300, y: 200 }, c: null };
const profile = (toolOptions?: Record<string, unknown>) => {
  const d = buildExtraDrawing(
    'fixed-range-volume-profile',
    { id: 'vp', createdTf: '1m' },
    { time: 0, price: 200 },
    { time: 1200, price: 300 },
  );

  return extraGeometry({ ...d, toolOptions }, anchors, g)!;
};

describe('fixed range volume profile rows', () => {
  it('renders identically when options are absent or default', () => {
    expect(profile({ rowsLayout: 'number-of-rows', rowSize: 24 })).toEqual(profile());
    expect(profile({ rowsLayout: 'bogus', rowSize: 'many' })).toEqual(profile());
  });

  it('uses the configured number of rows', () => {
    const rows = (geo: ReturnType<typeof profile>) =>
      new Set(geo.fills.map((fill) => fill.pts[0]!.y)).size;
    expect(rows(profile())).toBe(24);
    expect(rows(profile({ rowSize: 8 }))).toBe(8);
  });

  it('sizes rows from price ticks per row', () => {
    // Bars span 190–230: 40 price / (4 ticks × 0.5) = 20 rows.
    expect(
      profileRows(190, 230, { rowsLayout: 'ticks-per-row', rowSize: 4 }, 0.5),
    ).toEqual({ count: 20, step: 2 });
    expect(
      new Set(
        profile({ rowsLayout: 'ticks-per-row', rowSize: 4 }).fills.map(
          (fill) => fill.pts[0]!.y,
        ),
      ).size,
    ).toBe(20);
    // Without a known tick size the default 24-row layout is used.
    expect(
      profileRows(0, 48, { rowsLayout: 'ticks-per-row', rowSize: 4 }, undefined),
    ).toEqual({ count: 24, step: 2 });
    expect(FIXED_RANGE_VOLUME_PROFILE_OPTIONS.read({}).rowsLayout).toBe('number-of-rows');
  });
});

describe('tool options persistence', () => {
  const drawing: DrawingLine = {
    id: 'vp',
    type: 'fixed-range-volume-profile',
    price: 1,
    price2: 2,
    time: 10,
    time2: 20,
    color: '#2962ff',
    toolOptions: { rowsLayout: 'ticks-per-row', rowSize: 6, future: [1, { a: 2 }] },
  };

  it('round-trips through JSON and workspace layout decoding', () => {
    expect(JSON.parse(JSON.stringify(drawing))).toEqual(drawing);
    const layout = createLayout();
    layout.panes[0]!.drawings = [drawing];
    layout.panes[0]!.drawingSets = { [layout.panes[0]!.symbol]: [drawing] };
    const decoded = decodeLayout(JSON.parse(JSON.stringify(layout)));
    expect(decoded?.panes[0]?.drawings[0]?.toolOptions).toEqual(drawing.toolOptions);
    expect(decoded?.panes[0]?.drawingSets?.[layout.panes[0]!.symbol]?.[0]).toEqual(
      drawing,
    );
  });

  it('is captured by type defaults and named templates', () => {
    expect(pickStyle(drawing).toolOptions).toEqual(drawing.toolOptions);
    const style = captureDrawingTemplateStyle(drawing);
    expect(style.toolOptions).toEqual(drawing.toolOptions);
    const target = { ...drawing, id: 'other', toolOptions: undefined };
    expect(drawingTemplatePatch(target, style).toolOptions).toEqual(drawing.toolOptions);
  });

  it('rebases concurrent account edits of options and other fields', () => {
    const remote = { ...drawing, color: '#ff0000' };
    const after = { ...drawing, toolOptions: { ...drawing.toolOptions, rowSize: 9 } };
    const { drawings, conflicts } = rebaseDrawings(
      [remote],
      [{ id: drawing.id, before: drawing, after }],
    );
    expect(conflicts).toEqual([]);
    expect(drawings[0]).toEqual({ ...after, color: '#ff0000' });
    // Canonical comparison is key-order independent inside the options record.
    expect(
      canonical({ ...drawing, toolOptions: { rowSize: 6, rowsLayout: 'ticks-per-row' } }),
    ).toBe(
      canonical({ ...drawing, toolOptions: { rowsLayout: 'ticks-per-row', rowSize: 6 } }),
    );
  });
});
