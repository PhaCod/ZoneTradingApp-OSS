import type { IndicatorDefinition } from '../../indicators/registry/types.ts';
import { bubbleDetectionInputs, directionColors, numeric, toggle } from './inputs.ts';

export const volumeWatchDefinition: IndicatorDefinition = {
  id: 'zonetrading.volume-watch',
  name: 'Volume Watch · Multi-timeframe',
  nameKey: 'studyVolumeWatchName',
  version: 1,
  placement: 'overlay',
  descriptionKey: 'studyWatchDescription',
  styleControls: false,
  allowMultiple: false,
  inputs: [
    ...bubbleDetectionInputs,
    numeric('historyBars', 'studyHistoryBars', 550, 120, 2000),
    numeric('freshBars', 'studyFreshBars', 2, 0, 50),
    toggle('confirmedOnly', 'studyConfirmedOnly', false, 'studyDetection'),
    toggle('notify', 'studyWatchNotify', false, 'studyVisuals'),
    {
      key: 'timeframes',
      label: 'Timeframes',
      labelKey: 'studyTimeframes',
      kind: 'text',
      defaultValue: 'M1,M2,M3,M5,M6,M10,M15,M30,H1,H4,D1',
      group: 'studyDetection',
    },
    ...directionColors,
    {
      key: 'position',
      label: 'Position',
      labelKey: 'studyPosition',
      kind: 'select',
      defaultValue: 'top-left',
      group: 'studyVisuals',
      options: [
        { value: 'top-left', label: 'Top left', labelKey: 'studyTopLeft' },
        { value: 'top-right', label: 'Top right', labelKey: 'studyTopRight' },
        { value: 'bottom-left', label: 'Bottom left', labelKey: 'studyBottomLeft' },
        { value: 'bottom-right', label: 'Bottom right', labelKey: 'studyBottomRight' },
      ],
    },
  ],
  calculate: () => [],
};
