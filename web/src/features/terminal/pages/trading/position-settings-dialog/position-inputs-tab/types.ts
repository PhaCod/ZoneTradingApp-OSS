import type { PositionMetrics } from '../../../../lib/chart-plugins/drawing-tools/position.ts';
import type { DrawingLine } from '../../constants.ts';

export interface Props {
  text: (label: string) => string;
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
  isLong: boolean;
  priceDecimals: number;
  rangeField: (kind: 'stop' | 'target') => React.JSX.Element;
  m: PositionMetrics;
  ratio: (value: number) => void;
}
