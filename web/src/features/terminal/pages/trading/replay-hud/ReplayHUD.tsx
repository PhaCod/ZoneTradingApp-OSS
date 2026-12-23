import { StepBack } from 'lucide-react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../lib/utils.ts';
import { CHART_CONTROL } from '../chartControlStyles.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { ToolbarTooltip } from '../chart-toolbar/ToolbarTooltip.tsx';

export function ReplayHUD({
  active,
  onClick,
  disabled = false,
}: {
  active: boolean;
  onClick: () => void;
  disabled?: boolean;
}) {
  const text = useTerminalText();
  const label = text(active ? 'Exit bar replay' : 'Open bar replay');

  return (
    <ToolbarTooltip content={label}>
      <ControlButton
        type="button"
        disabled={disabled}
        onClick={onClick}
        aria-label={text('Replay')}
        aria-pressed={active}
        className={cn(CHART_CONTROL, active && 'bg-primary/10 text-primary')}
      >
        <StepBack
          className="h-[18px] w-[18px]"
          strokeWidth={1.6}
          aria-hidden="true"
        />
        <span className="hidden sm:inline">
          <TerminalText label={'Replay'} />
        </span>
      </ControlButton>
    </ToolbarTooltip>
  );
}
