import { ControlButton } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../../lib/utils.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';

export function IconButton({
  title,
  active,
  onClick,
  children,
}: {
  title: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  const text = useTerminalText();

  return (
    <ControlButton
      type="button"
      title={text(title)}
      aria-label={text(title)}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'p-1 rounded hover:bg-secondary',
        active ? 'text-primary bg-primary/15' : 'text-muted-foreground',
      )}
    >
      {children}
    </ControlButton>
  );
}
