import type { PositionSettings } from '../../../../lib/chart-plugins/drawing-tools/positionSettings.ts';
import type { DrawingLine } from '../../constants.ts';

export interface Props {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
  s: PositionSettings;
  config: (p: Partial<PositionSettings>) => void;
  text: (label: string) => string;
}
