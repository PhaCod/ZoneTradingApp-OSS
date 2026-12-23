import type { DrawingLine } from '../constants.ts';

export interface DrawingSettingsProps {
  drawing: DrawingLine;
  accountEquity?: number;
  accentColor?: string;
  /** Current chart timeframe — stamped as createdTf when scoping visibility. */
  currentTf: string;
  initialTab?: 'Style' | 'Text' | 'Coordinates';
  onUpdate: (d: DrawingLine) => void;
  onRemove: () => void;
  onClose: () => void;
}
