import type { IndicatorDefinition } from '../../indicators/registry/types.ts';
import { PINE_DEFINITION_ID } from './instances.ts';

export const pineDefinition: IndicatorDefinition = {
  id: PINE_DEFINITION_ID,
  name: 'Pine Script',
  version: 1,
  placement: 'overlay',
  styleControls: false,
  inputs: [],
  // Asynchronous Worker outputs are rendered by PineIndicators, never evaluated here.
  calculate: () => [],
};
