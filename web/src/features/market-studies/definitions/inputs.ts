import type { MessageKey } from '../../../shared/i18n/types.ts';
import type { IndicatorInput } from '../../indicators/registry/types.ts';

export function numeric(
  key: string,
  labelKey: MessageKey,
  defaultValue: number,
  min: number,
  max: number,
  group: MessageKey = 'studyDetection',
  step = 1,
): IndicatorInput {
  return {
    key,
    label: key,
    labelKey,
    kind: 'number',
    defaultValue,
    min,
    max,
    group,
    step,
  };
}

export function toggle(
  key: string,
  labelKey: MessageKey,
  defaultValue = true,
  group: MessageKey = 'studyVisuals',
): IndicatorInput {
  return { key, label: key, labelKey, kind: 'boolean', defaultValue, group };
}

export function ink(
  key: string,
  labelKey: MessageKey,
  defaultValue: string,
): IndicatorInput {
  return {
    key,
    label: key,
    labelKey,
    kind: 'color',
    defaultValue,
    group: 'studyVisuals',
  };
}

export const directionColors = [
  ink('bullColor', 'studyBullColor', '#089981'),
  ink('bearColor', 'studyBearColor', '#f23645'),
];

export const bubbleDetectionInputs: IndicatorInput[] = [
  numeric('pivotLength', 'studyPivotLength', 3, 1, 25),
  numeric('sourceLimit', 'studySourceLimit', 15, 1, 100),
  toggle('keepHistory', 'studyKeepBubbles', true, 'studyDetection'),
  toggle('dedupePerBar', 'studyDedupe', true, 'studyDetection'),
];
