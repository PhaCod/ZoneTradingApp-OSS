import type { ExtraDrawingType } from '../../../../../pages/trading/constants.ts';
import type { ExtraToolSettings } from '../options.ts';
import { FIB_TOOL_SETTINGS } from './fib.settings.ts';
import { GANN_PITCHFORK_TOOL_SETTINGS } from './gann-pitchfork.settings.ts';
import { LINES_RANGES_TOOL_SETTINGS } from './lines-ranges.settings.ts';
import { SHAPES_ANNOTATIONS_TOOL_SETTINGS } from './shapes-annotations.settings.ts';
import { VOLUME_TOOL_SETTINGS } from './volume.settings.ts';

/** Settings registry for every geometry tool; each lane owns one group file. */
export const EXTRA_TOOL_SETTINGS: Partial<Record<ExtraDrawingType, ExtraToolSettings>> = {
  ...VOLUME_TOOL_SETTINGS,
  ...FIB_TOOL_SETTINGS,
  ...GANN_PITCHFORK_TOOL_SETTINGS,
  ...LINES_RANGES_TOOL_SETTINGS,
  ...SHAPES_ANNOTATIONS_TOOL_SETTINGS,
};

export function extraToolSettings(type: ExtraDrawingType): ExtraToolSettings {
  return EXTRA_TOOL_SETTINGS[type] ?? {};
}
