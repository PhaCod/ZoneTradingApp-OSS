import type { IndicatorInstance } from '../../../indicators/registry/types.ts';
import type { JsonObject } from '../../../../shared/types/json.ts';
import {
  ICT_GROUPS,
  normalizeIctSettings,
  type IctInputKey,
  type IctSettings,
} from './settings.ts';
import type { IctScene } from './engine.ts';
import type { IctStyle, IctStyleGroup } from './appearance.ts';

export interface IctModule {
  id: string;
  name: string;
  groups: readonly string[];
  gates: readonly IctInputKey[];
  lines: readonly string[];
  styles: readonly IctStyleGroup[];
  profileOnly?: boolean;
}

const group = (prefix: string) => ICT_GROUPS.filter((value) => value.startsWith(prefix));
const module = (
  id: string,
  name: string,
  prefix: string,
  gates: IctInputKey[],
  lines: string[],
  styles: IctStyleGroup[],
): IctModule => ({ id: `ict.${id}`, name, groups: group(prefix), gates, lines, styles });

export const ICT_MODULES: readonly IctModule[] = [
  module(
    'swing',
    'ICT Swing Liquidity',
    '1.',
    ['showSwingLines'],
    ['bsl', 'ssl'],
    ['Swing'],
  ),
  module(
    'equal',
    'ICT Equal Highs / Lows',
    '2.',
    ['showEqhl'],
    ['eqh', 'eql'],
    ['Equal highs/lows'],
  ),
  module(
    'previous-day',
    'ICT Previous Day Levels',
    '3.',
    ['showPDH_L'],
    ['pdh', 'pdl'],
    ['HTF levels'],
  ),
  module(
    'previous-week',
    'ICT Previous Week Levels',
    '3.',
    ['showPWH_L'],
    ['pwh', 'pwl'],
    ['HTF levels'],
  ),
  module(
    'previous-month',
    'ICT Previous Month Levels',
    '3.',
    ['showPMH_L'],
    ['pmh', 'pml'],
    ['HTF levels'],
  ),
  module(
    'session-liquidity',
    'ICT Session Liquidity',
    '4.',
    ['showSessLiqLines'],
    ['asiaHigh', 'asiaLow', 'lonHigh', 'lonLow', 'nyHigh', 'nyLow'],
    ['Sessions'],
  ),
  module('session-background', 'ICT Session Backgrounds', '4b.', [], [], ['Sessions']),
  module(
    'midnight',
    'ICT Midnight Open',
    '4c.',
    ['showMidnightOpen'],
    ['midnight'],
    ['Midnight open'],
  ),
  module(
    'nwog',
    'ICT New Week Opening Gap',
    '4d.',
    ['showNWOG'],
    ['nwogHigh', 'nwogLow'],
    ['NWOG'],
  ),
  module(
    'fvg',
    'ICT Fair Value Gaps',
    '5.',
    ['showFvg'],
    ['fvgBull', 'fvgBear'],
    ['FVG / IFVG'],
  ),
  module(
    'ifvg',
    'ICT Inversion Gaps',
    '5.',
    ['showIfvg'],
    ['ifvgBull', 'ifvgBear'],
    ['FVG / IFVG'],
  ),
  {
    ...module(
      'fvg-profile',
      'ICT Gap Volume Profile / POC',
      '5b.',
      ['showFvg', 'showIfvg', 'enableFvgVp'],
      ['fvgBull', 'fvgBear', 'ifvgBull', 'ifvgBear'],
      ['FVG / IFVG'],
    ),
    groups: [...group('5.'), ...group('5b.')],
    profileOnly: true,
  },
  module('smt', 'ICT SMT Divergence', '6.', ['showSmt'], ['smtHigh', 'smtLow'], ['SMT']),
  ...[1, 2, 3, 4].map((index) =>
    module(
      `ema-${index}`,
      `ICT EMA ${index}`,
      '7.',
      [`showEMA${index}` as IctInputKey],
      [`ema${index}`],
      ['EMAs'],
    ),
  ),
  module('mtf-bias', 'ICT Multi-Timeframe Bias', '7.', ['show_mtf_table'], [], []),
];

export const ICT_GATES: readonly IctInputKey[] = [
  'showSwingLines',
  'showEqhl',
  'showPDH_L',
  'showPWH_L',
  'showPMH_L',
  'showSessLiqLines',
  'showAsiaBg',
  'showLonBg',
  'showNyBg',
  'showMidnightOpen',
  'showNWOG',
  'showFvg',
  'showIfvg',
  'enableFvgVp',
  'showSmt',
  'showEMA1',
  'showEMA2',
  'showEMA3',
  'showEMA4',
  'show_mtf_table',
];

/** Compact blue level style (preset reference) for liquidity/level labels. */
const LEVEL_COLOR = '#3179f5';
const level = (low: boolean): Partial<IctStyle> => ({
  lineColor: LEVEL_COLOR,
  textColor: LEVEL_COLOR,
  fontSize: 6,
  offsetX: 11,
  ...(low ? { offsetY: 2 } : {}),
});
const LEVEL_LINES = [
  'pdh',
  'pdl',
  'pwh',
  'pwl',
  'pmh',
  'pml',
  'asiaHigh',
  'asiaLow',
  'lonHigh',
  'lonLow',
  'nyHigh',
  'nyLow',
] as const;
const NEW_INSTANCE_LINES: Record<string, Partial<IctStyle>> = {
  ...Object.fromEntries(
    LEVEL_LINES.map((key) => [key, level(/(l|Low)$/.test(key))] as const),
  ),
  midnight: level(false),
  fvgBull: { fontSize: 6 },
  fvgBear: { fontSize: 6 },
  ifvgBull: { fontSize: 6 },
  ifvgBear: { fontSize: 6 },
};
const SESSION_BACKGROUND = '#2962ff26';
const NEW_INSTANCE_INPUTS: Partial<Record<IctInputKey, string | number | boolean>> = {
  midnightHistoryDays: 2,
  asiaBgColor: SESSION_BACKGROUND,
  lonBgColor: SESSION_BACKGROUND,
  nyBgColor: SESSION_BACKGROUND,
};

/**
 * Settings seeded into a newly added module instance only. Saved instances —
 * including ones stored without settings — keep the Pine/native fallbacks.
 */
export function ictModuleDefaultSettings(definition: IctModule): IctSettings {
  const lines = Object.fromEntries(
    definition.lines
      .filter((key) => key in NEW_INSTANCE_LINES)
      .map((key) => [key, NEW_INSTANCE_LINES[key]!]),
  );

  return ictModuleSettings(definition, {
    inputs: NEW_INSTANCE_INPUTS,
    appearance: { lines },
  });
}

export function ictModuleSettings(definition: IctModule, raw?: unknown): IctSettings {
  const settings = normalizeIctSettings(raw);
  const background = definition.id === 'ict.session-background';
  for (const gate of ICT_GATES) {
    const selectableBackground =
      background && ['showAsiaBg', 'showLonBg', 'showNyBg'].includes(gate);
    const selectableGap =
      definition.profileOnly && ['showFvg', 'showIfvg'].includes(gate);
    if (!selectableBackground && !selectableGap) {
      settings.inputs[gate] = definition.gates.includes(gate);
    }
  }

  return settings;
}

/** Volume profiles retain zone calculations/history requests but render no duplicate zone fills. */
export function ictModuleScene(definition: IctModule, scene: IctScene): IctScene {
  if (!definition.profileOnly) {
    return scene;
  }

  return {
    lines: scene.lines.filter((line) => line.id.endsWith(':poc')),
    boxes: scene.boxes.filter((box) => box.id.includes(':vp:')),
    emas: [],
  };
}

export function splitIctBundle(instance: IndicatorInstance): IndicatorInstance[] {
  const original = normalizeIctSettings(instance.inputs.settings);

  return ICT_MODULES.map((definition) => ({
    id: crypto.randomUUID(),
    definitionId: definition.id,
    version: 1,
    enabled:
      instance.enabled &&
      (definition.profileOnly
        ? Boolean(original.inputs.enableFvgVp) &&
          (Boolean(original.inputs.showFvg) || Boolean(original.inputs.showIfvg))
        : definition.gates.length
          ? definition.gates.some((gate) => Boolean(original.inputs[gate]))
          : ['showAsiaBg', 'showLonBg', 'showNyBg'].some((gate) =>
              Boolean(original.inputs[gate as IctInputKey]),
            )),
    inputs: { settings: original as unknown as JsonObject },
    style: { ...instance.style },
    extensions: { ...instance.extensions, sourceBundleId: instance.id },
  }));
}

export function ictModuleInputAllowed(definition: IctModule, key: string): boolean {
  if (ICT_GATES.includes(key as IctInputKey)) {
    return (
      (definition.id === 'ict.session-background' &&
        ['showAsiaBg', 'showLonBg', 'showNyBg'].includes(key)) ||
      (definition.profileOnly === true && ['showFvg', 'showIfvg'].includes(key))
    );
  }
  const ema = definition.id.match(/^ict\.ema-(\d)$/)?.[1];
  if (ema) {
    return key === `lenEMA${ema}` || key === `colEMA${ema}`;
  }
  if (definition.id === 'ict.mtf-bias') {
    return key === 'tbl_pos_str';
  }

  return true;
}
