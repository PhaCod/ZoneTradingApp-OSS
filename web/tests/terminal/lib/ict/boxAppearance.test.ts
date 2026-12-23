import { describe, expect, it } from 'vitest';
import {
  ictStyleFor,
  normalizeIctAppearance,
} from '../../../../src/features/terminal/lib/ict/appearance.ts';
import { ictBoxDrawing } from '../../../../src/features/terminal/lib/ict/boxAppearance.ts';
import { getRectangleSettings } from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/rectangleSettings.ts';

const box = {
  id: 'zone:1',
  styleKey: 'fvgBull',
  x1: 0,
  x2: 5,
  top: 12,
  bottom: 10,
  color: '#12345633',
  text: '1.62K',
  textColor: '#ffffff',
};
describe('ICT rectangle appearance', () => {
  it('preserves the saved Pine appearance and shared CE input by default', () => {
    const appearance = normalizeIctAppearance(null);
    const midline = {
      id: 'zone:1:mid',
      x1: 0,
      x2: 5,
      y1: 11,
      y2: 11,
      color: '#abcdef',
      width: 1,
      style: 'dashed',
    };
    const d = ictBoxDrawing(box, ictStyleFor(appearance, 'fvgBull'), midline);
    expect(d).toMatchObject({
      fillColor: '#123456',
      fillOpacity: 0.2,
      text: '1.62K',
      textAlign: 'right',
    });
    expect(getRectangleSettings(d)).toMatchObject({
      showFill: true,
      showBorder: false,
      showCenterLine: true,
      centerLineColor: '#abcdef',
      textVertical: 'middle',
      textPadding: 0,
    });
  });
  it('round-trips separate FVG/IFVG styles and nested rectangle options', () => {
    const appearance = normalizeIctAppearance({
      lines: {
        fvgBull: {
          labelText: 'Demand\nCE',
          textAlign: 'center',
          box: {
            fillColor: '#223344',
            fillOpacity: 0,
            borderColor: '#abcdef',
            bold: true,
            rectangleSettings: {
              showFill: false,
              showBorder: true,
              showCenterLine: true,
              textVertical: 'bottom',
              centerLineWidth: 0.3,
            },
          },
        },
        ifvgBear: {
          box: { fillColor: '#ff0000', rectangleSettings: { showCenterLine: false } },
        },
      },
    });
    const saved = normalizeIctAppearance(JSON.parse(JSON.stringify(appearance)));
    const d = ictBoxDrawing(box, ictStyleFor(saved, 'fvgBull'));
    expect(d).toMatchObject({
      color: '#abcdef',
      fillColor: '#223344',
      fillOpacity: 0,
      bold: true,
      text: 'Demand\nCE',
      textAlign: 'center',
    });
    expect(getRectangleSettings(d)).toMatchObject({
      showFill: false,
      showBorder: true,
      showCenterLine: true,
      textVertical: 'bottom',
      centerLineWidth: 0.3,
    });
    expect(ictStyleFor(saved, 'ifvgBear').box?.fillColor).toBe('#ff0000');
    expect(ictStyleFor(saved, 'fvgBear').box).toBeUndefined();
  });
  it('inherits nested settings without freezing parent values into child overrides', () => {
    const appearance = normalizeIctAppearance({
      base: { box: { rectangleSettings: { textPadding: 4 } } },
      groups: {
        'FVG / IFVG': {
          box: {
            fillColor: '#123456',
            rectangleSettings: { showCenterLine: true, textVertical: 'top' },
          },
        },
      },
      lines: {
        ifvgBull: {
          box: { borderColor: '#abcdef', rectangleSettings: { textVertical: 'bottom' } },
        },
      },
    });
    const child = ictStyleFor(appearance, 'ifvgBull');
    expect(child.box).toMatchObject({
      fillColor: '#123456',
      borderColor: '#abcdef',
      rectangleSettings: { textPadding: 4, showCenterLine: true, textVertical: 'bottom' },
    });
    expect(appearance.lines.ifvgBull?.box?.rectangleSettings).toEqual({
      textVertical: 'bottom',
    });
    expect(appearance.groups['FVG / IFVG']?.box?.rectangleSettings?.textVertical).toBe(
      'top',
    );
  });
  it('validates stored colors and sizes and never accepts chart anchors', () => {
    const style = ictStyleFor(
      normalizeIctAppearance({
        lines: {
          fvgBull: {
            box: {
              fillColor: 'invalid',
              fillOpacity: -2,
              opacity: 4,
              fontFamily: 'injected',
              price: 123,
              rectangleSettings: {
                centerLineWidth: 100,
                textPadding: -10,
                textVertical: 'bad',
                unknown: 'bad',
              },
            },
          },
        },
      }),
      'fvgBull',
    );
    expect(style.box).toMatchObject({
      fillOpacity: 0,
      opacity: 1,
      rectangleSettings: { centerLineWidth: 10, textPadding: 0, textVertical: 'middle' },
    });
    expect(style.box).not.toHaveProperty('price');
    expect(style.box).not.toHaveProperty('fillColor');
    expect(style.box?.rectangleSettings).not.toHaveProperty('unknown');
  });
  it('styles the prior FVG segment without duplicating its active-zone label', () => {
    const style = ictStyleFor(
      normalizeIctAppearance({ lines: { fvgBull: { labelText: 'FVG' } } }),
      'fvgBull',
    );
    expect(ictBoxDrawing({ ...box, id: 'zone:1:old' }, style).text).toBe('');
  });
});
