import type { DrawingLine } from '../constants.ts';

export interface DrawingToolbarProps {
  drawing: DrawingLine;
  accentColor?: string;
  toolbarDock?: 'left' | 'right' | 'top' | 'bottom';
  toolbarStick?: boolean;
  onUpdate: (d: DrawingLine) => void;
  onClone: () => void;
  onRemove: () => void;
  onOpenSettings: () => void;
  onOpenTextSettings?: () => void;
}
