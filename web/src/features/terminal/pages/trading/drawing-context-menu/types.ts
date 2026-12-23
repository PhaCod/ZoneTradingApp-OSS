import type { DrawingLine } from '../constants.ts';

export interface DrawingContextMenuProps {
  drawing: DrawingLine;
  x: number;
  y: number;
  onClose: () => void;
  onSettings: () => void;
  onDuplicate: () => void;
  onReorder: (dir: 'front' | 'back') => void;
  onToggleLock: () => void;
  onToggleAlert: () => void;
  onRemove: () => void;
}
