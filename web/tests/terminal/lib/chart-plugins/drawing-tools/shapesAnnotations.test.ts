import { describe, expect, it } from 'vitest';
import {
  buildExtraDrawing,
  EXTRA_TOOLS,
  type GeoCtx,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extraTools.ts';
import {
  priceLabelText,
  withOpacity,
  wrapText,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/shapes-annotations.ts';
import {
  ARROW_MARK_OPTIONS,
  CALLOUT_OPTIONS,
  COMMENT_OPTIONS,
  ROTATED_RECTANGLE_OPTIONS,
  SHAPES_ANNOTATIONS_TOOL_SETTINGS,
  type ShapesAnnotationsToolType,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/settings/shapes-annotations.settings.ts';
import { shapesAnnotationsToolsVi } from '../../../../../src/features/terminal/i18n/drawing-tools/shapes-annotations.vi.ts';
import type { DrawingLine } from '../../../../../src/features/terminal/pages/trading/constants.ts';

const g: GeoCtx = {
  width: 800,
  height: 500,
  distance: (value) => value.toFixed(2),
  price: (value) => value.toFixed(2),
  bars: (from, to) => (to - from) / 60,
  priceToY: (price) => 500 - price,
  closes: () => [],
  candles: () => [],
  priceOffset: 0,
};

const anchors = {
  a: { x: 100, y: 300 },
  b: { x: 300, y: 200 },
  c: { x: 200, y: 360 },
};

const TOOLS: ShapesAnnotationsToolType[] = [
  'circle',
  'rotated-rectangle',
  'arc',
  'curve',
  'arrow-marker',
  'arrow-mark-up',
  'arrow-mark-down',
  'callout',
  'price-label',
  'flag-mark',
  'signpost',
  'comment',
];

/** Drawing as saved before tool options existed (no toolOptions, no new defaults). */
function legacy(type: ShapesAnnotationsToolType, extra: Partial<DrawingLine> = {}) {
  const d: DrawingLine = {
    id: type,
    type,
    color: EXTRA_TOOLS[type].color,
    width: 1.5,
    price: 200,
    time: 0,
    price2: 300,
    time2: 1200,
    price3: 140,
    time3: 600,
    ...extra,
  };

  return d;
}

const geo = (d: DrawingLine) =>
  EXTRA_TOOLS[d.type as ShapesAnnotationsToolType].geometry(anchors, d, g)!;

const withOptions = (d: DrawingLine, toolOptions: Record<string, unknown>) => ({
  ...d,
  toolOptions,
});

describe('shapes and annotations options', () => {
  it('registers an options schema for every tool in the group', () => {
    for (const type of TOOLS) {
      expect(SHAPES_ANNOTATIONS_TOOL_SETTINGS[type]?.options, type).toBeTruthy();
    }
  });

  it('has a Vietnamese label for every option, section and select choice', () => {
    for (const type of TOOLS) {
      const schema = SHAPES_ANNOTATIONS_TOOL_SETTINGS[type]!.options!.schema;
      for (const section of schema.sections) {
        expect(shapesAnnotationsToolsVi[section.title], section.title).toBeTruthy();
        for (const option of section.options) {
          expect(shapesAnnotationsToolsVi[option.label], option.label).toBeTruthy();
          if (option.hint) {
            expect(shapesAnnotationsToolsVi[option.hint], option.hint).toBeTruthy();
          }
          if (option.kind === 'select') {
            for (const choice of option.options) {
              expect(shapesAnnotationsToolsVi[choice.label], choice.label).toBeTruthy();
            }
          }
        }
      }
    }
  });

  it('reads typed defaults and validates stored values', () => {
    expect(ROTATED_RECTANGLE_OPTIONS.read({})).toMatchObject({
      background: true,
      extendLeft: false,
      extendRight: false,
      textVAlign: 'middle',
      textHAlign: 'center',
      wrap: false,
    });
    expect(
      ARROW_MARK_OPTIONS.read({ toolOptions: { size: 'huge', textPosition: 'head' } }),
    ).toMatchObject({ size: 'normal', textPosition: 'head' });
    expect(CALLOUT_OPTIONS.read({ toolOptions: { wrapWidth: 5 } }).wrapWidth).toBe(40);
    expect(COMMENT_OPTIONS.defaults().border.enabled).toBe(true);
  });

  it('gives shape tools a Text tab without adding default text', () => {
    const d = buildExtraDrawing(
      'circle',
      { id: 'c', createdTf: '1m' },
      { time: 0, price: 1 },
      { time: 60, price: 2 },
    );
    expect(EXTRA_TOOLS.circle.text).toBe('');
    expect(d.text).toBeUndefined();
    expect(geo(d).texts).toEqual([]);
  });

  it('builds new comments with the colours they render', () => {
    const d = buildExtraDrawing(
      'comment',
      { id: 'n', createdTf: '1m' },
      { time: 0, price: 1 },
      { time: 0, price: 1 },
    );
    expect(d).toMatchObject({
      fillColor: '#ffffff',
      textColor: '#131722',
      fillOpacity: 1,
    });
  });
});

describe('shapes and annotations geometry without options (legacy rendering)', () => {
  it('keeps shapes unchanged', () => {
    const c = geo(legacy('circle'));
    expect(c.fills).toHaveLength(1);
    expect(c.fills[0]!.alpha).toBe(0.14);
    expect(c.strokes).toHaveLength(1);
    expect(c.texts).toEqual([]);

    const r = geo(legacy('rotated-rectangle'));
    expect(r.strokes).toEqual([{ pts: r.fills[0]!.pts, closed: true }]);
    expect(r.fills[0]!.pts[0]).toEqual(anchors.a);
    expect(r.fills[0]!.pts[1]).toEqual(anchors.b);

    const arc = geo(legacy('arc'));
    expect(arc.fills[0]!.alpha).toBe(0.1);

    const curve = geo(legacy('curve'));
    expect(curve.fills).toEqual([]);
    expect(curve.strokes).toHaveLength(2);
    expect(curve.strokes[0]).toEqual({ pts: curve.strokes[0]!.pts });
    expect(curve.strokes[1]).toMatchObject({ style: 'dotted', alpha: 0.35, width: 1 });
  });

  it('keeps arrow labels and annotation boxes unchanged', () => {
    const marker = geo(legacy('arrow-marker', { text: 'Go' })).texts[0]!;
    expect(marker).toMatchObject({ align: 'right', baseline: 'middle', text: 'Go' });
    expect(marker.x).toBeLessThan(anchors.a.x);

    const up = geo(legacy('arrow-mark-up', { text: 'Buy' })).texts[0]!;
    expect(up).toMatchObject({ x: 100, y: 326, baseline: 'top' });
    const down = geo(legacy('arrow-mark-down', { text: 'Sell' })).texts[0]!;
    expect(down).toMatchObject({ y: 274, baseline: 'bottom' });

    const callout = geo(legacy('callout')).texts[0]!;
    expect(callout).toMatchObject({ text: 'Callout', box: '#2962ff', color: '#ffffff' });
    expect(callout.border).toBeUndefined();

    const comment = geo(legacy('comment', { color: '#ff9800' })).texts[0]!;
    expect(comment).toMatchObject({
      box: '#ffffff',
      border: '#ff9800',
      borderWidth: 1,
      color: '#131722',
    });

    const price = geo(legacy('price-label')).texts[0]!;
    expect(price).toMatchObject({ text: '200.00', box: '#2962ff' });

    const sign = geo(legacy('signpost')).texts;
    expect(sign).toHaveLength(1);
    expect(sign[0]).toMatchObject({ text: 'Signpost', box: '#2962ff', y: 258 });

    const flag = geo(legacy('flag-mark'));
    expect(flag.strokes[0]!.pts[1]).toEqual({ x: 100, y: 274 });
  });
});

describe('shapes and annotations geometry honours options', () => {
  it('toggles shape backgrounds', () => {
    for (const type of ['circle', 'rotated-rectangle', 'arc'] as const) {
      expect(geo(withOptions(legacy(type), { background: false })).fills, type).toEqual(
        [],
      );
    }
    expect(geo(withOptions(legacy('curve'), { background: true })).fills).toHaveLength(1);
  });

  it('extends the rotated rectangle and draws its middle line', () => {
    const base = geo(legacy('rotated-rectangle')).fills[0]!.pts;
    const left = geo(withOptions(legacy('rotated-rectangle'), { extendLeft: true }))
      .fills[0]!.pts;
    expect(left[0]!.x).toBeLessThan(-500);
    expect(left[1]).toEqual(base[1]);
    const right = geo(withOptions(legacy('rotated-rectangle'), { extendRight: true }))
      .fills[0]!.pts;
    expect(right[1]!.x).toBeGreaterThan(1300);
    expect(right[0]).toEqual(base[0]);

    const middle = geo(
      withOptions(legacy('rotated-rectangle'), {
        middleLine: { enabled: true, color: '#ff0000', width: 2, style: 'solid' },
      }),
    ).strokes[1]!;
    expect(middle).toMatchObject({ color: '#ff0000', width: 2, style: 'solid' });
    const mid = (p: { x: number; y: number }, q: { x: number; y: number }) => ({
      x: (p.x + q.x) / 2,
      y: (p.y + q.y) / 2,
    });
    expect(middle.pts[0]!.x).toBeCloseTo(mid(base[0]!, base[3]!).x);
    expect(middle.pts[1]!.y).toBeCloseTo(mid(base[1]!, base[2]!).y);
  });

  it('places, styles and wraps shape text', () => {
    const d = legacy('circle', {
      text: 'one two three four five six seven',
      fontSize: 10,
      bold: true,
      italic: true,
      textColor: '#00ff00',
    });
    const r = Math.hypot(200, 100);
    const centered = geo(d).texts[0]!;
    expect(centered).toMatchObject({
      x: 100,
      y: 300,
      align: 'center',
      baseline: 'middle',
      bold: true,
      italic: true,
      size: 10,
      color: '#00ff00',
    });
    const corner = geo(
      withOptions(d, { textVAlign: 'top', textHAlign: 'left', wrap: true }),
    ).texts[0]!;
    expect(corner).toMatchObject({ align: 'left', baseline: 'top' });
    expect(corner.x).toBeCloseTo(100 - r + 4);
    expect(corner.y).toBeCloseTo(300 - r + 4);
    const narrow = geo(
      withOptions(
        { ...d, text: 'alpha beta gamma delta' },
        { wrap: true, textHAlign: 'right' },
      ),
    ).texts[0]!;
    expect(narrow.align).toBe('right');
    for (const t of ['rotated-rectangle', 'arc', 'curve'] as const) {
      expect(geo(legacy(t, { text: 'Zone' })).texts[0]?.text, t).toBe('Zone');
    }
  });

  it('adds curve arrow heads by screen side and hides control lines', () => {
    const curve = geo(
      withOptions(legacy('curve'), {
        leftEnd: 'arrow',
        controlLines: false,
      }),
    );
    expect(curve.strokes).toHaveLength(1);
    expect(curve.strokes[0]).toMatchObject({ arrowStart: true });
    expect(curve.strokes[0]!.arrowEnd).toBeUndefined();
  });

  it('moves arrow labels to the head and scales arrow marks', () => {
    const marker = geo(
      withOptions(legacy('arrow-marker', { text: 'Go' }), { textPosition: 'head' }),
    ).texts[0]!;
    expect(marker.align).toBe('left');
    expect(marker.x).toBeGreaterThan(anchors.b.x);

    const up = geo(
      withOptions(legacy('arrow-mark-up', { text: 'Buy' }), { textPosition: 'head' }),
    ).texts[0]!;
    expect(up).toMatchObject({ y: 296, baseline: 'bottom' });
    const large = geo(withOptions(legacy('arrow-mark-up'), { size: 'large' })).fills[0]!;
    expect(large.pts[3]).toEqual({ x: 106, y: 333 });
    const flag = geo(withOptions(legacy('flag-mark'), { size: 'small' }));
    expect(flag.strokes[0]!.pts[1]!.y).toBeCloseTo(300 - 26 * 0.7);
  });

  it('applies label background opacity, borders and wrapping', () => {
    const callout = geo(
      withOptions(
        legacy('callout', {
          text: 'a long callout text here',
          fillColor: '#ff0000',
          fillOpacity: 0.5,
          italic: true,
        }),
        {
          border: { enabled: true, color: '#00ff00', width: 1, style: 'solid' },
          borderWidth: 3,
          wrap: true,
          wrapWidth: 40,
        },
      ),
    );
    expect(callout.texts[0]).toMatchObject({
      box: 'rgba(255,0,0,0.5)',
      border: '#00ff00',
      borderWidth: 3,
      italic: true,
    });
    expect(callout.texts[0]!.text.split('\n').length).toBeGreaterThan(1);
    expect(callout.fills[0]).toMatchObject({ color: '#ff0000', alpha: 0.5 });

    const comment = geo(
      withOptions(legacy('comment'), {
        border: { enabled: false, color: '#2962ff', width: 1, style: 'solid' },
      }),
    ).texts[0]!;
    expect(comment.border).toBeUndefined();
  });

  it('composes price label text and signpost emoji/plate', () => {
    expect(priceLabelText(legacy('price-label', { text: 'TP' }), '1.25', true)).toBe(
      'TP 1.25',
    );
    expect(priceLabelText(legacy('price-label', { text: 'TP' }), '1.25', false)).toBe(
      'TP',
    );
    expect(priceLabelText(legacy('price-label'), '1.25', false)).toBe('1.25');
    expect(
      geo(withOptions(legacy('price-label', { text: 'SL' }), { showPrice: false }))
        .texts[0]!.text,
    ).toBe('SL');

    const sign = geo(
      withOptions(legacy('signpost', { text: 'News' }), {
        emoji: true,
        emojiChar: '🚀',
        plate: false,
      }),
    ).texts;
    expect(sign).toHaveLength(2);
    expect(sign[0]).toMatchObject({ text: '🚀', baseline: 'bottom' });
    expect(sign[1]!.box).toBeUndefined();
    expect(sign[1]!.y).toBeLessThan(sign[0]!.y);
  });
});

describe('shapes and annotations helpers', () => {
  it('wraps by estimated glyph width and keeps explicit breaks', () => {
    expect(wrapText('aaa bbb ccc', 30, 10)).toBe('aaa\nbbb\nccc');
    expect(wrapText('aaaaaaaaaa', 30, 10)).toBe('aaaaa\naaaaa');
    expect(wrapText('a b\nc', 1000, 10)).toBe('a b\nc');
  });

  it('applies opacity only to hex colours', () => {
    expect(withOpacity('#ffffff', 1)).toBe('#ffffff');
    expect(withOpacity('#fff', 0.25)).toBe('rgba(255,255,255,0.25)');
    expect(withOpacity('rgba(1,2,3,1)', 0.5)).toBe('rgba(1,2,3,1)');
  });
});

describe('shapes/annotations review regressions', () => {
  it('reads the legacy comment border the geometry draws', () => {
    const old = legacy('comment', { color: '#123456' });
    expect(COMMENT_OPTIONS.read(old).border).toEqual({
      enabled: true,
      color: '#123456',
      width: 1,
      style: 'solid',
    });
    expect(geo(old).texts[0]!.border).toBe('#123456');
    const off = {
      ...old,
      toolOptions: { border: { ...COMMENT_OPTIONS.read(old).border, enabled: false } },
    };
    expect(geo(off).texts[0]!.border).toBeUndefined();
  });

  it('declares the colours label tools render for unset text/background', () => {
    const settings = SHAPES_ANNOTATIONS_TOOL_SETTINGS;
    expect(settings.comment!.effectiveColors!(legacy('comment'))).toEqual({
      fillColor: '#ffffff',
      textColor: '#131722',
    });
    for (const type of ['callout', 'price-label', 'signpost'] as const) {
      const d = legacy(type, { text: 'x' });
      expect(settings[type]!.effectiveColors!(d).textColor, type).toBe('#ffffff');
      const rendered = geo(d).texts.find((text) => text.box);
      expect(rendered!.color, type).toBe('#ffffff');
    }
    expect(
      settings.signpost!.effectiveColors!(
        legacy('signpost', { toolOptions: { plate: false } }),
      ),
    ).toEqual({});
  });

  it('wraps sanely for odd sizes and widths', () => {
    expect(wrapText('a b c', 1000, 11)).toBe('a b c');
    expect(wrapText('abcdefghij', 1, 11)).toBe('a\nb\nc\nd\ne\nf\ng\nh\ni\nj');
    expect(wrapText('one two', 100, 0)).toBe('one two');
    expect(() => wrapText('x'.repeat(5000), 40, Number.NaN)).not.toThrow();
    expect(wrapText('', 100, 11)).toBe('');
  });

  it('never throws on malicious stored options', () => {
    for (const type of TOOLS) {
      const d = legacy(type, {
        text: 'Hello world',
        fontSize: -4,
        toolOptions: {
          wrap: true,
          wrapWidth: 'wide',
          border: { enabled: true, color: 'expression(1)' },
          size: 'huge',
          emoji: true,
          emojiChar: { toString: 1 },
          middleLine: null,
        },
      });
      expect(() => geo(d), type).not.toThrow();
    }
  });
});
