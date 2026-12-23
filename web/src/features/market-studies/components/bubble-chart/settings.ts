import type { JsonObject } from '../../../../shared/types/json.ts';
import type { IndicatorInput } from '../../../indicators/registry/types.ts';
import { bubbleDetectionInputs, numeric, toggle } from '../../definitions/inputs.ts';

export function parseBubbleSettings(value: string): JsonObject {
  try {
    const parsed: unknown = JSON.parse(value);

    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as JsonObject)
      : {};
  } catch {
    return {};
  }
}

export const bubbleChartInputs: IndicatorInput[] = [
  ...bubbleDetectionInputs,
  numeric('historyBars', 'studyHistoryBars', 550, 120, 2000),
  toggle('confirmedOnly', 'studyConfirmedOnly', false, 'studyDetection'),
  numeric('sensitivity', 'studySensitivity', 1, 0.1, 5, 'studyVisuals', 0.1),
  numeric('pixelScale', 'studyPixelScale', 1, 0.25, 4, 'studyVisuals', 0.25),
  numeric('opacity', 'studyOpacity', 70, 5, 100, 'studyVisuals', 5),
  numeric('maxBubbles', 'studyMaxBubbles', 70, 1, 1000, 'studyVisuals'),
  toggle('showVolume', 'studyShowVolume', false),
];
