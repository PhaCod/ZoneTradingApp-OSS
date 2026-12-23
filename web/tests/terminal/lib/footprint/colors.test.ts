import { describe, expect, it } from 'vitest';
import {
  footprintBackground,
  footprintBubbleColor,
  footprintCellBackground,
  footprintContrast,
  footprintTextColor,
} from '../../../../src/features/terminal/lib/footprint/colors.ts';

describe('footprint text contrast', () => {
  it.each(['#ffffff', '#0b0e14', '#808080', 'rgba(255,255,255,.8)'])(
    'keeps labels readable on chart and cell backgrounds %s',
    (background) => {
      for (const dark of [true, false]) {
        for (const preferred of ['#ffffff', '#000000', '#5d6068', '#0ecb81', '#f6465d']) {
          const base = footprintBackground(background, dark);
          expect(
            footprintContrast(footprintTextColor(preferred, base), base),
          ).toBeGreaterThanOrEqual(4.5);
          for (const fill of ['#ffffff', '#000000', '#0ecb81', '#f6465d']) {
            for (const alpha of [0, 0.08, 0.25, 0.46]) {
              const cell = footprintCellBackground(fill, alpha, base);
              const resolved = footprintTextColor(preferred, cell);
              expect(footprintContrast(resolved, cell)).toBeGreaterThanOrEqual(4.5);
            }
          }
        }
      }
    },
  );
  it('preserves existing readable colors and supports shorthand hex and translucent colors', () => {
    const bg = footprintBackground('#fff', true);
    expect(footprintTextColor('#222222', bg)).toBe('#222222');
    expect(footprintTextColor('#ffffff', bg)).not.toBe('#ffffff');
    const cell = footprintCellBackground('#0008', 0.46, bg);
    expect(
      footprintContrast(footprintTextColor('rgba(255,255,255,0.1)', cell), cell),
    ).toBeGreaterThanOrEqual(4.5);
  });
  it('keeps translucent bubble fills visible on matching, light and dark backgrounds', () => {
    for (const background of [
      '#ffffff',
      '#000000',
      '#0b0e14',
      '#808080',
      '#2196f3',
      '#ef5350',
      '#00aa00',
    ]) {
      for (const preferred of [
        background,
        '#ffffff',
        '#000000',
        '#00aa00',
        'rgba(255,255,255,0)',
      ]) {
        const base = footprintBackground(background, false);
        for (const positive of [true, false]) {
          const color = footprintBubbleColor(preferred, positive, base);
          const cell = footprintCellBackground(color, 0.55, base);
          const cellCss = `rgb(${cell.r},${cell.g},${cell.b})`;
          expect(footprintContrast(cellCss, base)).toBeGreaterThanOrEqual(1.59);
          expect(
            footprintContrast(footprintTextColor(color, base), base),
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
    const bg = footprintBackground('#ffffff', false);
    expect(footprintBubbleColor('#ffffff', true, bg)).not.toBe(
      footprintBubbleColor('#000000', false, bg),
    );
    expect(footprintBubbleColor('#d02020', false, bg)).toBe('#d02020');
  });
});
