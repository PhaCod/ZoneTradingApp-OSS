import { expect, it } from 'vitest';
import { ICT_INPUTS } from '../../../../src/features/terminal/lib/ict/inputs.ts';
import {
  expandedIctInput,
  type IctInput,
} from '../../../../src/features/terminal/lib/ict/settings.ts';
import {
  isIctInputAppearance,
  isIctUniqueStyleInput,
} from '../../../../src/features/terminal/lib/ict/settingsSections.ts';

const fields = (ICT_INPUTS as readonly IctInput[]).map(expandedIctInput);
it('keeps signal detection, volume profile and shared distances in Inputs', () => {
  for (const key of [
    'liqPivotLookback',
    'showFvg',
    'showIfvg',
    'fvgMinSizeTicks',
    'fvgMaxSizeTicks',
    'signal_pref',
    'fvgShowVolAsText',
    'fvgVolTextMode',
    'enableFvgVp',
    'vpOpacity',
    'vpBins',
    'customVpTf',
    'showPocLine',
    'vpMinGapPoints',
    'vpMaxGapPoints',
    'smtTicker',
    'smtPivotTiming',
    'smtInverse',
    'smtOffsetTicks',
    'htfHighOffsetTicks',
    'htfLowOffsetTicks',
  ]) {
    expect(isIctInputAppearance(fields.find((field) => field.key === key)!), key).toBe(
      false,
    );
  }
});
it('removes duplicated source colors, widths, labels and sizes from Inputs', () => {
  for (const key of [
    'bslColor',
    'smtLineWidth',
    'midnightOpenWidth',
    'htfLineStyleOpt',
    'htfTextSizeOpt',
    'bslText',
    'fvgText',
    'ifvgText',
    'showMidline',
    'fvgTextRightSpaces',
    'bslOffsetTicks',
    'midnightOpenOffsetTicks',
  ]) {
    expect(isIctInputAppearance(fields.find((field) => field.key === key)!), key).toBe(
      true,
    );
  }
});
it('shows only unique session-background colors alongside shared Style controls', () => {
  expect(fields.filter(isIctUniqueStyleInput).map((field) => field.key)).toEqual([
    'asiaBgColor',
    'lonBgColor',
    'nyBgColor',
  ]);
});
