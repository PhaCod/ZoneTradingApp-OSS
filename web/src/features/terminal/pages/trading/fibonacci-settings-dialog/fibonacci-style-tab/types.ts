import type { FibSettings } from '../../../../lib/chart-plugins/drawing-tools/fibonacci.ts';
import type { DrawingLine } from '../../constants.ts';

export interface Props {
  settings: FibSettings;
  config: (p: Partial<FibSettings>) => void;
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}
