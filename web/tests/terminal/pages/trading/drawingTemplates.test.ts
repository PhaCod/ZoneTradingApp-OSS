import { storage as localStorage } from '../../../terminal-storage.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DrawingLine,
  DrawingType,
} from '../../../../src/features/terminal/pages/trading/constants.ts';
import {
  defaultDrawingTemplate,
  deleteTemplate,
  drawingTemplatePatch,
  getTemplates,
  pickStyle,
  saveTemplate,
} from '../../../../src/features/terminal/pages/trading/drawingStyles.ts';
import { getFibSettings } from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/fibonacci.ts';
import { getPositionSettings } from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/positionSettings.ts';
import {
  drawingTimeframes,
  drawingVisibilityPatch,
  drawingVisibleOnTimeframe,
} from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/drawingVisibility.ts';

vi.mock('../../../../src/features/terminal/services/store/store.tsx', () => ({
  useAuthStore: { getState: () => ({ user: { id: 'template-test' } }) },
}));
export const kinds: DrawingType[] = [
  'trendline',
  'horizontal',
  'vertical',
  'channel',
  'rectangle',
  'ellipse',
  'triangle',
  'arrow',
  'path',
  'text',
  'note',
  'price-note',
  'fibonacci',
  'fibextension',
  'position',
];
const d: DrawingLine = {
  id: 'original',
  type: 'trendline',
  price: 100,
  price2: 120,
  price3: 110,
  time: 100,
  time2: 200,
  time3: 300,
  text: 'Keep this note',
  color: '#ff0000',
  width: 3,
  visibleTimeframes: ['5m'],
};

describe('drawing templates', () => {
  beforeEach(() => localStorage.clear());
  it.each(kinds)(
    'round-trips All TF and empty visibility in named %s templates',
    (type) => {
      saveTemplate('All', { ...d, type, visibleTimeframes: null });
      expect(
        drawingTemplatePatch({ ...d, type }, getTemplates(type)[0]!.style)
          .visibleTimeframes,
      ).toBeNull();
      saveTemplate('None', { ...d, type, visibleTimeframes: [] });
      expect(
        drawingTemplatePatch(
          { ...d, type },
          getTemplates(type).find((t) => t.name === 'None')!.style,
        ).visibleTimeframes,
      ).toEqual([]);
    },
  );
  it('saves, replaces and deletes names independently for all stored tools', () => {
    for (const type of kinds) {
      saveTemplate('BE', { ...d, type });
    }
    expect(getTemplates()).toHaveLength(kinds.length);
    for (const type of kinds) {
      expect(getTemplates(type)).toEqual([expect.objectContaining({ name: 'BE', type })]);
    }
    saveTemplate(' BE ', { ...d, type: 'rectangle', color: '#0000ff' });
    expect(getTemplates()).toHaveLength(kinds.length);
    expect(getTemplates('rectangle')[0]?.style.color).toBe('#0000ff');
    expect(getTemplates('trendline')[0]?.style.color).toBe('#ff0000');
    deleteTemplate('BE', 'rectangle');
    expect(getTemplates('rectangle')).toHaveLength(0);
    expect(getTemplates('trendline')).toHaveLength(1);
  });
  it.each(kinds)('applies only appearance and restores defaults for %s', (type) => {
    const original = {
      ...d,
      type,
      locked: true,
      hidden: true,
      alertEnabled: true,
      accountSize: 5000,
      riskPct: 2,
      lotSize: 100,
      stopPrice: 90,
      targetPrice: 130,
    };
    saveTemplate('Style', {
      ...original,
      color: '#000000',
      width: 1,
      text: 'NWOG',
      textColor: '#123456',
      textAlign: 'right',
      textPosition: 'below',
      textAlongLine: true,
      textOffsetX: 8,
      textOffsetY: -4,
      time: 99999,
      accountSize: 1,
    });
    const template = getTemplates(type)[0]!;
    for (const key of [
      'id',
      'type',
      'price',
      'time',
      'stopPrice',
      'targetPrice',
      'accountSize',
      'riskPct',
      'lotSize',
      'hidden',
      'locked',
    ]) {
      expect(template.style).not.toHaveProperty(key);
    }
    expect(template.style.visibleTimeframes).toEqual(['5m']);
    const applied = {
      ...original,
      ...drawingTemplatePatch({ ...original, visibleTimeframes: ['1h'] }, template.style),
    };
    expect(applied).toMatchObject({
      color: '#000000',
      width: 1,
      time: 100,
      price: 100,
      text: 'NWOG',
      textColor: '#123456',
      textAlign: 'right',
      textPosition: 'below',
      textAlongLine: true,
      textOffsetX: 8,
      textOffsetY: -4,
      visibleTimeframes: ['5m'],
      locked: true,
      hidden: true,
      accountSize: 5000,
      riskPct: 2,
      lotSize: 100,
      stopPrice: 90,
      targetPrice: 130,
    });
    const reset = {
      ...applied,
      ...drawingTemplatePatch(applied, defaultDrawingTemplate(applied)),
    };
    expect(reset.time).toBe(d.time);
    expect(reset.visibleTimeframes).toEqual(['5m']);
    expect(reset.accountSize).toBe(5000);
  });
  it('keeps old untyped styles available and isolates nested legacy tool styles', () => {
    localStorage.setItem(
      'trader_prefs:template-test',
      JSON.stringify({
        drawingTemplates: JSON.stringify([
          { name: 'Legacy', style: { color: '#123456' } },
          { name: 'Fib legacy', style: { fibLevels: [0, 0.5, 1] } },
        ]),
      }),
    );
    expect(getTemplates('rectangle').map((t) => t.name)).toEqual(['Legacy']);
    expect(getTemplates('fibextension').map((t) => t.name)).toEqual([
      'Legacy',
      'Fib legacy',
    ]);
    expect(
      drawingTemplatePatch(d, getTemplates('trendline')[0]!.style),
    ).not.toHaveProperty('text');
  });
  it('saves multiline and empty text explicitly without copying it into automatic defaults', () => {
    saveTemplate('NWOG', { ...d, text: 'NWOG\nWeekly gap', bold: true, fontSize: 16 });
    expect(drawingTemplatePatch(d, getTemplates('trendline')[0]!.style)).toMatchObject({
      text: 'NWOG\nWeekly gap',
      bold: true,
      fontSize: 16,
    });
    saveTemplate('Blank', { ...d, text: '' });
    expect(
      drawingTemplatePatch(
        d,
        getTemplates('trendline').find((t) => t.name === 'Blank')!.style,
      ).text,
    ).toBe('');
    expect(pickStyle({ ...d, text: 'NWOG' })).not.toHaveProperty('text');
  });
  it('deep-copies fib levels, preserves legacy visibility and adapts Long/Short default names', () => {
    const fib = {
      ...d,
      type: 'fibonacci' as const,
      visibleTimeframes: undefined,
      fibSettings: getFibSettings({ ...d, type: 'fibonacci' }),
    };
    fib.fibSettings.restrictTimeframes = true;
    fib.fibSettings.timeframes = ['1h'];
    fib.fibSettings.levels[0] = {
      ...fib.fibSettings.levels[0]!,
      color: '#123456',
      colorMode: 'custom',
      width: 3,
    };
    saveTemplate('Fib', fib);
    const saved = getTemplates('fibonacci')[0]!;
    fib.fibSettings.levels[0]!.color = '#abcdef';
    expect(saved.style.fibSettings?.levels[0]?.color).toBe('#123456');
    const applied = drawingTemplatePatch(fib, saved.style);
    expect(applied.visibleTimeframes).toEqual(['1h']);
    expect(applied.fibSettings?.restrictTimeframes).toBe(true);
    const long = { ...d, type: 'position' as const, side: 'long' as const };
    saveTemplate('Position', { ...long, positionSettings: getPositionSettings(long) });
    expect(
      drawingTemplatePatch({ ...long, side: 'short' }, getTemplates('position')[0]!.style)
        .positionSettings?.entryLabel,
    ).toBe('Short');
  });
});

describe('shared drawing visibility', () => {
  it.each(kinds)('supports all, exact and empty timeframe selections for %s', (type) => {
    const drawing = { ...d, type };
    expect(drawingVisibleOnTimeframe(drawing, '5m')).toBe(true);
    expect(drawingVisibleOnTimeframe(drawing, '1h')).toBe(false);
    const none = { ...drawing, ...drawingVisibilityPatch(drawing, []) };
    expect(drawingTimeframes(none)).toEqual([]);
    expect(drawingVisibleOnTimeframe(none, '5m')).toBe(false);
    const all = { ...none, ...drawingVisibilityPatch(none, undefined) };
    expect(drawingTimeframes(all)).toBeUndefined();
    expect(drawingVisibleOnTimeframe(all, '1s')).toBe(true);
    expect(pickStyle(none)).not.toHaveProperty('visibleTimeframes');
  });
  it('preserves old current-timeframe and nested restrictions and lets an explicit all override them', () => {
    const legacy = {
      ...d,
      visibleTimeframes: undefined,
      visibility: 'tf' as const,
      createdTf: '15m',
    };
    expect(drawingTimeframes(legacy)).toEqual(['15m']);
    const fib = {
      ...legacy,
      type: 'fibonacci' as const,
      fibSettings: {
        ...getFibSettings(legacy),
        restrictTimeframes: true,
        timeframes: ['1h'],
      },
    };
    expect(drawingTimeframes(fib)).toEqual([]);
    expect(
      drawingTimeframes({ ...fib, ...drawingVisibilityPatch(fib, undefined) }),
    ).toBeUndefined();
  });
});
