import type { LucideIcon } from 'lucide-react';
import { ControlButton } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../../lib/utils.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';

export function MenuItem({
  icon: Icon,
  label,
  danger,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  danger?: boolean;
  onClick: () => void;
}) {
  const text = useTerminalText();

  return (
    <ControlButton
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2 px-3 py-1.5 text-xs hover:bg-secondary text-left',
        danger ? 'text-[#f6465d]' : 'text-foreground',
      )}
    >
      <Icon className="h-3.5 w-3.5" />
      {text(label)}
    </ControlButton>
  );
}
