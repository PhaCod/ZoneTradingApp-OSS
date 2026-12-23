import { describe, expect, it } from 'vitest';
import { volumeToolsVi } from '../../../../../../src/features/terminal/i18n/drawing-tools/volume.vi.ts';
import {
  ANCHORED_VWAP_OPTIONS,
  timeframeLabel,
  timeframeSeconds,
  VOLUME_PROFILE_OPTIONS,
  VOLUME_TOOL_SETTINGS,
} from '../../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/settings/volume.settings.ts';
import { TIMEFRAMES } from '../../../../../../src/shared/types/market.ts';

describe('volume tool settings schema', () => {
  it('defaults reproduce the original profile', () => {
    expect(VOLUME_PROFILE_OPTIONS.defaults()).toMatchObject({
      rowsLayout: 'number-of-rows',
      rowSize: 24,
      volume: 'up-down',
      valueAreaVolume: 70,
      resolution: 'chart',
      extendPocRight: false,
      extendValueAreaRight: false,
      showHistogram: true,
      placement: 'left',
      widthPercent: 30,
      showValues: false,
      poc: { enabled: true, color: '#f23645', width: 1.5, style: 'solid' },
      pocLabel: true,
      developingPoc: { enabled: false },
      showValueArea: true,
      vah: { enabled: false },
      val: { enabled: false },
      developingValueArea: { enabled: false },
    });
  });

  it('validates stored values and falls back to defaults', () => {
    const read = VOLUME_PROFILE_OPTIONS.read({
      toolOptions: {
        resolution: '15m',
        valueAreaVolume: 250,
        widthPercent: 0,
        volume: 'bogus',
        placement: 'right',
      },
    });
    expect(read.resolution).toBe('15m');
    expect(read.valueAreaVolume).toBe(100);
    expect(read.widthPercent).toBe(1);
    expect(read.volume).toBe('up-down');
    expect(read.placement).toBe('right');
  });

  it('reads unstored colours from the drawing so the dialog shows what is drawn', () => {
    // A new drawing (blue, 40 % fill) resolves to exactly the schema defaults.
    const fresh = VOLUME_PROFILE_OPTIONS.read({
      color: '#2962ff',
      fillOpacity: 0.4,
    } as never);
    expect(fresh.upColor).toEqual({ color: '#2962ff', opacity: 0.18 });
    expect(fresh.downColor).toEqual({ color: '#f0b90b', opacity: 0.18 });
    expect(fresh.valueAreaUpColor).toEqual({ color: '#2962ff', opacity: 0.4 });
    expect(fresh.poc).toEqual({
      enabled: true,
      color: '#f23645',
      width: 1.5,
      style: 'solid',
    });
    // An older drawing styled through the generic rows keeps its look.
    const legacy = {
      color: '#2962ff',
      fillColor: '#e91e63',
      fillOpacity: 0.6,
      lineStyle: 'dashed' as const,
      toolOptions: { valueAreaUpColor: { color: '#00ff00', opacity: 0.5 } },
    };
    const read = VOLUME_PROFILE_OPTIONS.read(legacy as never);
    expect(read.upColor.color).toBe('#e91e63');
    expect(read.upColor.opacity).toBeCloseTo(0.27);
    expect(read.downColor).toEqual({ color: '#e91e63', opacity: read.upColor.opacity });
    expect(read.valueAreaUpColor).toEqual({ color: '#00ff00', opacity: 0.5 });
    expect(read.valueAreaDownColor).toEqual({ color: '#e91e63', opacity: 0.6 });
    expect(read.poc.style).toBe('dashed');
    // Patches still store only the edited key.
    expect(VOLUME_PROFILE_OPTIONS.patch({}, { rowSize: 8 })).toEqual({
      toolOptions: { rowSize: 8 },
    });
  });

  it('hides the generic line/fill rows for profiles but keeps the VWAP line', () => {
    expect(VOLUME_TOOL_SETTINGS['fixed-range-volume-profile']).toMatchObject({
      line: false,
      fill: false,
    });
    expect(VOLUME_TOOL_SETTINGS['anchored-volume-profile']).toMatchObject({
      line: false,
      fill: false,
    });
    expect(VOLUME_TOOL_SETTINGS['anchored-vwap']?.line).toBeUndefined();
  });

  it('offers auto, chart and every shared timeframe as resolutions', () => {
    const resolution = VOLUME_PROFILE_OPTIONS.options.find(
      (option) => option.key === 'resolution',
    );
    expect(resolution?.kind).toBe('select');
    const values =
      resolution?.kind === 'select' ? resolution.options.map((item) => item.value) : [];
    expect(values).toEqual(['auto', 'chart', ...TIMEFRAMES]);
    expect(timeframeSeconds('4h')).toBe(14_400);
    expect(timeframeSeconds('1w')).toBe(604_800);
    expect(timeframeLabel('1m')).toBe('1 minute');
    expect(timeframeLabel('15m')).toBe('15 minutes');
  });

  it('defaults anchored VWAP to hlc3 with disabled 1/2/3 bands and a label', () => {
    expect(ANCHORED_VWAP_OPTIONS.defaults()).toMatchObject({
      source: 'hlc3',
      band1: { enabled: false },
      band1Multiplier: 1,
      band2: { enabled: false },
      band2Multiplier: 2,
      band3: { enabled: false },
      band3Multiplier: 3,
      fillBands: true,
      bandFillOpacity: 10,
      priceLabel: true,
    });
  });

  it('registers all three tools and translates every label', () => {
    expect(Object.keys(VOLUME_TOOL_SETTINGS).sort()).toEqual([
      'anchored-volume-profile',
      'anchored-vwap',
      'fixed-range-volume-profile',
    ]);
    const labels = new Set<string>();
    for (const settings of Object.values(VOLUME_TOOL_SETTINGS)) {
      for (const section of settings?.options?.schema.sections ?? []) {
        labels.add(section.title);
        for (const option of section.options) {
          labels.add(option.label);
          if (option.hint) {
            labels.add(option.hint);
          }
          if (option.kind === 'select') {
            option.options.forEach((item) => labels.add(item.label));
          }
        }
      }
    }
    const missing = [...labels].filter((label) => !volumeToolsVi[label]);
    expect(missing).toEqual([]);
    expect(volumeToolsVi['15 minutes']).toBe('15 phút');
    expect(volumeToolsVi['1 week']).toBe('1 tuần');
  });
});
