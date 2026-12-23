import { describe, expect, it } from 'vitest';
import {
  ICT_MODULES,
  ICT_GATES,
  ictModuleInputAllowed,
  ictModuleScene,
  ictModuleSettings,
  splitIctBundle,
} from '../../../../src/features/terminal/lib/ict/modules.ts';
import { normalizeIctSettings } from '../../../../src/features/terminal/lib/ict/settings.ts';
import { splitIctLayout } from '../../../../src/features/terminal/integration/splitIctLayout.ts';
import { createLayout } from '../../../../src/features/workspaces/model.ts';

describe('independent ICT modules', () => {
  it('exposes eighteen separately owned definitions', () => {
    expect(ICT_MODULES).toHaveLength(18);
    expect(new Set(ICT_MODULES.map((module) => module.id)).size).toBe(18);
  });

  it.each(ICT_MODULES.map((module) => [module.name, module] as const))(
    '%s enables only its own calculations',
    (_name, module) => {
      const settings = ictModuleSettings(module);
      for (const gate of ICT_GATES) {
        if (
          (module.id === 'ict.session-background' &&
            ['showAsiaBg', 'showLonBg', 'showNyBg'].includes(gate)) ||
          (module.profileOnly && ['showFvg', 'showIfvg'].includes(gate))
        ) {
          continue;
        }
        expect(settings.inputs[gate], gate).toBe(module.gates.includes(gate));
      }
    },
  );

  it('keeps source settings immutable and styles independent', () => {
    const source = normalizeIctSettings(null);
    const original = structuredClone(source);
    const first = ictModuleSettings(ICT_MODULES[0]!, source);
    const second = ictModuleSettings(ICT_MODULES[1]!, source);
    first.inputs.liqPivotLookback = 31;
    first.appearance.lines.bsl = { lineColor: '#123456' };
    expect(source).toEqual(original);
    expect(second.inputs.liqPivotLookback).not.toBe(31);
  });

  it('hides unrelated EMA inputs and module enable flags', () => {
    const ema = ICT_MODULES.find((module) => module.id === 'ict.ema-2')!;
    expect(ictModuleInputAllowed(ema, 'lenEMA2')).toBe(true);
    expect(ictModuleInputAllowed(ema, 'lenEMA1')).toBe(false);
    expect(ictModuleInputAllowed(ema, 'showEMA2')).toBe(false);
  });

  it('the profile renderer does not duplicate FVG boxes', () => {
    const profile = ICT_MODULES.find((module) => module.profileOnly)!;
    const line = {
      id: 'fvg:1:poc',
      x1: 0,
      x2: 1,
      y1: 2,
      y2: 2,
      color: '#fff',
      width: 1,
      style: 'solid',
    };
    const zone = { id: 'fvg:1', x1: 0, x2: 1, top: 2, bottom: 1, color: '#123456' };
    const scene = {
      lines: [line, { ...line, id: 'fvg:1:mid' }],
      boxes: [zone, { ...zone, id: 'fvg:1:vp:0' }],
      emas: [],
    };
    expect(ictModuleScene(profile, scene)).toEqual({
      lines: [line],
      boxes: [{ ...zone, id: 'fvg:1:vp:0' }],
      emas: [],
    });
    expect(scene.boxes).toHaveLength(2);
  });

  it('retains the selected gap families when splitting volume profiles', () => {
    const profile = ICT_MODULES.find((module) => module.profileOnly)!;
    const settings = ictModuleSettings(profile, {
      inputs: { showFvg: false, showIfvg: true },
    });
    expect(settings.inputs.showFvg).toBe(false);
    expect(settings.inputs.showIfvg).toBe(true);
    expect(settings.inputs.enableFvgVp).toBe(true);
    expect(ictModuleInputAllowed(profile, 'showFvg')).toBe(true);
  });

  it('preserves unknown bundle versions without attempting to interpret them', () => {
    const layout = createLayout();
    layout.panes[0]!.indicators = [
      {
        id: 'future',
        definitionId: 'legacy.ICT',
        version: 2,
        enabled: true,
        inputs: { future: 'data' },
        style: {},
      },
    ];
    expect(splitIctLayout(layout)).toBe(layout);
  });

  it('splits an existing bundle once, preserving originals and disabled features', () => {
    const layout = createLayout();
    const bundle = {
      id: 'original-ict',
      definitionId: 'legacy.ICT',
      version: 1,
      enabled: true,
      inputs: { settings: { inputs: { showSmt: false, enableFvgVp: false } } },
      style: {},
    };
    layout.panes[0]!.indicators = [bundle];
    const split = splitIctLayout(layout);
    expect(split.panes[0]!.indicators).toHaveLength(18);
    expect(split.panes[0]!.extensions?.ictBundleSources).toEqual([bundle]);
    expect(
      split.panes[0]!.indicators.find((instance) => instance.definitionId === 'ict.smt')
        ?.enabled,
    ).toBe(false);
    expect(
      split.panes[0]!.indicators.find(
        (instance) => instance.definitionId === 'ict.fvg-profile',
      )?.enabled,
    ).toBe(false);
    expect(layout.panes[0]!.indicators).toEqual([bundle]);
    expect(splitIctLayout(split)).toBe(split);
    expect(
      splitIctBundle({ ...bundle, enabled: false }).every(
        (instance) => !instance.enabled,
      ),
    ).toBe(true);
  });
});
