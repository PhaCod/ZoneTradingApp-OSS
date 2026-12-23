import type {
  IndicatorDefinition,
  IndicatorInput,
} from '../../indicators/registry/types.ts';
import { ink, numeric, toggle } from './inputs.ts';

export const trendlineDefinition: IndicatorDefinition = {
  id: 'zonetrading.trendline-architect',
  name: 'Trendline Architect · Quantum Algo',
  nameKey: 'studyTrendlineArchitectName',
  version: 1,
  placement: 'overlay',
  descriptionKey: 'studyTrendDescription',
  styleControls: false,
  inputs: [
    numeric('pivotLength', 'studyPivotLength', 8, 3, 30),
    numeric('maxSpan', 'studyMaxSpan', 150, 20, 300),
    numeric('maxPerSide', 'studyMaxPerSide', 3, 1, 5),
    numeric('maxAge', 'studyMaxAge', 250, 50, 500),
    numeric('keepHistory', 'studyKeepLines', 8, 0, 30),
    numeric('geometryTolerance', 'studyGeometry', 0.02, 0, 0.5, 'studyDetection', 0.01),
    numeric(
      'duplicatePrice',
      'studyDuplicatePrice',
      0.5,
      0.05,
      3,
      'studyDetection',
      0.05,
    ),
    numeric(
      'duplicateSlope',
      'studyDuplicateSlope',
      0.5,
      0.05,
      3,
      'studyDetection',
      0.05,
    ),
    numeric(
      'touchTolerance',
      'studyTouchTolerance',
      0.2,
      0.05,
      2,
      'studyLifecycle',
      0.05,
    ),
    numeric('touchesNeeded', 'studyTouchesNeeded', 3, 3, 6, 'studyLifecycle'),
    numeric('breakBuffer', 'studyBreakBuffer', 0.1, 0, 3, 'studyLifecycle', 0.05),
    numeric('retestWindow', 'studyRetestWindow', 30, 5, 100, 'studyLifecycle'),
    toggle('confirmedBreakOnly', 'studyConfirmedLinesOnly', true, 'studyLifecycle'),
    {
      key: 'minimumGrade',
      label: 'Minimum breakout grade',
      labelKey: 'studyMinimumGrade',
      kind: 'select',
      defaultValue: 'B',
      group: 'studyLifecycle',
      options: ['A', 'B', 'C'].map((value) => ({ value, label: value })),
    },
    toggle('showSupport', 'studyShowSupport'),
    toggle('showResistance', 'studyShowResistance'),
    toggle('showForming', 'studyShowForming'),
    toggle('showConfirmed', 'studyShowConfirmed'),
    toggle('showBroken', 'studyShowBroken'),
    toggle('showTouches', 'studyShowTouches'),
    toggle('showTouchCount', 'studyShowTouchCount'),
    toggle('showBreakout', 'studyShowBreakout'),
    toggle('showRetest', 'studyShowRetest'),
    toggle('showChannel', 'studyShowChannel'),
    numeric('channelTolerance', 'studyChannelTolerance', 25, 5, 60, 'studyVisuals', 5),
    toggle('followCurrentBar', 'studyFollowCurrentBar'),
    numeric('extensionBars', 'studyExtension', 6, 0, 300, 'studyVisuals'),
    numeric('maxTouchDots', 'studyMaxTouchDots', 30, 0, 80, 'studyVisuals'),
    numeric('maxSignals', 'studyMaxSignals', 10, 0, 40, 'studyVisuals'),
    ...(['forming', 'confirmed', 'broken'] as const).flatMap(
      (stage): IndicatorInput[] => [
        numeric(
          `${stage}Width`,
          stage === 'forming'
            ? 'studyFormingWidth'
            : stage === 'confirmed'
              ? 'studyConfirmedWidth'
              : 'studyBrokenWidth',
          stage === 'confirmed' ? 2 : 1,
          1,
          4,
          'studyVisuals',
        ),
        {
          key: `${stage}Style`,
          label: `${stage} style`,
          labelKey:
            stage === 'forming'
              ? 'studyFormingStyle'
              : stage === 'confirmed'
                ? 'studyConfirmedStyle'
                : 'studyBrokenStyle',
          kind: 'select' as const,
          defaultValue:
            stage === 'forming' ? 'dotted' : stage === 'confirmed' ? 'solid' : 'dashed',
          group: 'studyVisuals' as const,
          options: ['solid', 'dashed', 'dotted'].map((value) => ({
            value,
            label: value,
            labelKey:
              value === 'solid'
                ? ('lineStyleSolid' as const)
                : value === 'dashed'
                  ? ('lineStyleDashed' as const)
                  : ('lineStyleDotted' as const),
          })),
        },
      ],
    ),
    ink('supportColor', 'studyBullColor', '#00a89d'),
    ink('resistanceColor', 'studyBearColor', '#e8365f'),
    ink('breakColor', 'studyGradeColor', '#d99b1e'),
    ink('brokenColor', 'studyBrokenColor', '#5c6b80'),
    ink('channelColor', 'studyChannelColor', '#d99b1e'),
  ],
  calculate: () => [],
};
