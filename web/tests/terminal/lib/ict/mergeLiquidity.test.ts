import { describe, expect, it } from 'vitest';
import {
  normalizeIctAppearance,
  ictFontSize,
  ictStyleFor,
} from '../../../../src/features/terminal/lib/ict/appearance.ts';
import { normalizeIctSettings } from '../../../../src/features/terminal/lib/ict/settings.ts';
import { prepareIctLines } from '../../../../src/features/terminal/lib/ict/mergeLiquidity.ts';
import type { IctLine } from '../../../../src/features/terminal/lib/ict/engine.ts';

const level = (id: string, text: string, price = 100, x1 = 0, x2 = 20): IctLine => ({
  id,
  text,
  x1,
  x2,
  y1: price,
  y2: price,
  color: '#111111',
  width: 1,
  style: '─',
  offset: 0.5,
});
describe('individual ICT line styles and overlapping liquidity', () => {
  it('keeps PDH and PDL stroke, text, offsets and size independent through persistence normalization', () => {
    const settings = normalizeIctSettings({
      appearance: {
        lines: {
          pdh: {
            lineWidth: 0.2,
            linePattern: 'dotted',
            fontSize: 5,
            textPosition: 'above',
            offsetY: -4,
            offsetPx: 8,
          },
          pdl: {
            lineWidth: 1.5,
            lineColor: '#aa1234',
            fontSize: 9.5,
            textPosition: 'below',
            textAnchor: 'start',
            offsetPx: null,
          },
        },
      },
    });
    const [high, low] = prepareIctLines(
      [level('pdh', 'PDH', 110), level('pdl', 'PDL', 90)],
      settings.appearance,
      0.01,
    );
    expect(high).toMatchObject({
      width: 0.2,
      style: 'dotted',
      offset: 8,
      resolvedStyle: { fontSize: 5, textPosition: 'above', offsetY: -4 },
    });
    expect(low).toMatchObject({
      width: 1.5,
      color: '#aa1234',
      offset: 0.5,
      resolvedStyle: { fontSize: 9.5, textAnchor: 'start' },
    });
    expect(ictFontSize('tiny', high!.resolvedStyle)).toBe(5);
    expect(ictFontSize('tiny', low!.resolvedStyle)).toBe(9.5);
  });
  it('migrates per-line tick offset settings to pixels without leaving a price offset override', () => {
    const appearance = normalizeIctAppearance({
      lines: { pdh: { offsetTicks: 8 }, pdl: { offsetTicks: -6, offsetPx: null } },
    });
    expect(appearance.lines.pdh).toEqual({ offsetPx: 8 });
    expect(appearance.lines.pdl).toEqual({ offsetPx: null });
    const source = [level('pdh', 'PDH')];
    expect(prepareIctLines(source, appearance, 0.01)[0]!.offset).toBe(8);
    expect(prepareIctLines(source, appearance, 1)[0]!.offset).toBe(8);
  });
  it('accepts a numerical input size and retains named sizes from older saved configs', () => {
    expect(
      normalizeIctSettings({ inputs: { htfTextSizeOpt: 6.5, sessTextSizeOpt: 'small' } })
        .inputs,
    ).toMatchObject({ htfTextSizeOpt: 6.5, sessTextSizeOpt: 'small' });
    expect(ictFontSize('6.5', ictStyleFor(normalizeIctAppearance(null), 'pdl'))).toBe(
      6.5,
    );
  });
  it('retains legacy SMT distance magnitudes and independent label placement on reload', () => {
    const settings = normalizeIctSettings({
      inputs: { smtOffsetTicks: -9 },
      appearance: {
        lines: {
          smtHigh: { textPosition: 'below', offsetPx: 12.5 },
          smtLow: { textPosition: 'above', offsetPx: 8 },
        },
      },
    });
    expect(settings.inputs.smtOffsetTicks).toBe(9);
    expect(settings.appearance.lines.smtHigh).toEqual({
      textPosition: 'below',
      offsetPx: 12.5,
    });
    expect(settings.appearance.lines.smtLow).toEqual({
      textPosition: 'above',
      offsetPx: 8,
    });
  });
  it("combines three same-price liquidity levels with a stable member's complete style", () => {
    const appearance = normalizeIctAppearance({
      lines: {
        pdl: { lineColor: '#ff0000', lineWidth: 0.2 },
        nyLow: { lineColor: '#00ff00', lineWidth: 2 },
      },
    });
    const source = [
      level('pdl', 'PDL     ', 100, 2, 20),
      level('ny:false', 'Ny.L    ', 100, 10, 30),
      level('asia:false', 'As.L ', 100, 5, 25),
    ];
    const merged = prepareIctLines(source, appearance, 0.01);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ text: 'PDL/Ny.L/As.L', x1: 2, x2: 30 });
    expect(merged[0]!.mergedIds).toHaveLength(3);
    const styledMember = prepareIctLines(
      source,
      { ...appearance, mergeLiquidity: false },
      0.01,
    ).find((line) => line.id === merged[0]!.id)!;
    expect(merged[0]!.color).toBe(styledMember.color);
    expect(merged[0]!.width).toBe(styledMember.width);
    expect(prepareIctLines([...source].reverse(), appearance, 0.01)[0]!.id).toBe(
      merged[0]!.id,
    );
  });
  it('preserves different prices and disconnected history and excludes SMT/FVG profiles', () => {
    const lines = [
      level('pdl', 'PDL', 100, 0, 5),
      level('ny:false', 'Ny.L', 100, 6, 10),
      level('ssl', 'SSL', 100.01),
      level('zone:1:poc', 'Volume', 100),
      level('smt:h:1', 'SMT', 100),
    ];
    expect(prepareIctLines(lines, normalizeIctAppearance(null), 0.01)).toHaveLength(5);
  });
  it('keeps custom labels, excludes hidden labels, and can disable merging', () => {
    const appearance = normalizeIctAppearance({
      lines: { pdl: { labelText: 'Yesterday low' }, nyLow: { showText: false } },
    });
    const source = [level('pdl', 'PDL'), level('ny:false', 'Ny.L'), level('ssl', 'SSL')];
    expect(prepareIctLines(source, appearance, 0.01)[0]!.text).toBe('Yesterday low/SSL');
    expect(
      prepareIctLines(source, { ...appearance, mergeLiquidity: false }, 0.01),
    ).toHaveLength(3);
  });
});
