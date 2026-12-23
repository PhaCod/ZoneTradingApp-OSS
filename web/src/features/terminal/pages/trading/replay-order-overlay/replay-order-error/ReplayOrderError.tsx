import { X } from 'lucide-react';
import { ControlButton } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { TerminalText } from '../../../../i18n/TerminalText.tsx';
import type { Props } from './types.ts';

export function ReplayOrderError({ error, setError }: Props) {
  return (
    <div
      role="alert"
      className="pointer-events-auto absolute bottom-10 left-3 flex max-w-[80%] items-center gap-2 rounded-sm border border-destructive/40 bg-card px-2 py-1 text-[11px] text-destructive"
    >
      <TerminalText label={error} />
      <ControlButton
        type="button"
        aria-label="Dismiss replay order error"
        onClick={() => setError(null)}
      >
        <X className="h-3 w-3" />
      </ControlButton>
    </div>
  );
}
