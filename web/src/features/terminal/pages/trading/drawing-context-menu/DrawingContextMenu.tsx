import '../drawing-quick-controls/drawing-quick-controls.css';
import '../drawing-settings-controls/drawing-settings-controls.css';
import {
  Bell,
  ChevronsDown,
  ChevronsUp,
  Copy,
  Lock,
  LockOpen,
  Settings2,
  Trash2,
} from 'lucide-react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { MenuItem } from './menu-item/MenuItem.tsx';
import type { DrawingContextMenuProps } from './types.ts';

export function DrawingContextMenu({
  drawing,
  x,
  y,
  onClose,
  onSettings,
  onDuplicate,
  onReorder,
  onToggleLock,
  onToggleAlert,
  onRemove,
}: DrawingContextMenuProps) {
  const text = useTerminalText();
  const canAlert = drawing.type === 'horizontal' || drawing.type === 'trendline';
  const act = (fn: () => void) => () => {
    fn();
    onClose();
  };

  return (
    <>
      <ControlButton
        type="button"
        aria-label={text('Close menu')}
        className="fixed inset-0 z-40 cursor-default"
        onClick={onClose}
      />
      <div
        className="fixed z-40 w-44 rounded-md bg-card border border-border shadow-2xl py-1"
        style={{ left: x, top: y }}
      >
        <MenuItem
          icon={Settings2}
          label="Settings"
          onClick={act(onSettings)}
        />
        <MenuItem
          icon={Copy}
          label="Duplicate"
          onClick={act(onDuplicate)}
        />
        <MenuItem
          icon={ChevronsUp}
          label="Bring to front"
          onClick={act(() => onReorder('front'))}
        />
        <MenuItem
          icon={ChevronsDown}
          label="Send to back"
          onClick={act(() => onReorder('back'))}
        />
        <MenuItem
          icon={drawing.locked ? LockOpen : Lock}
          label={drawing.locked ? 'Unlock' : 'Lock'}
          onClick={act(onToggleLock)}
        />
        {canAlert && (
          <MenuItem
            icon={Bell}
            label={drawing.alertEnabled ? 'Remove alert' : 'Add alert'}
            onClick={act(onToggleAlert)}
          />
        )}
        <div className="my-1 border-t border-border/60" />
        <MenuItem
          icon={Trash2}
          label="Delete"
          danger
          onClick={act(onRemove)}
        />
      </div>
    </>
  );
}
