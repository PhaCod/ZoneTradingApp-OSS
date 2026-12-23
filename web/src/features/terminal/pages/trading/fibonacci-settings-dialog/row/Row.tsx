import type { ReactNode } from 'react';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';

export function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  const text = useTerminalText();

  return (
    <div className="drawing-settings__row">
      <div className="min-w-0">
        <span className="text-[11px]">{text(label)}</span>
        {hint && <p className="mt-0.5 text-[11px] text-muted-foreground">{text(hint)}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}
