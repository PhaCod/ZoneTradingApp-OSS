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
        <div className="text-[11px]">{text(label)}</div>
        {hint && (
          <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
            {text(hint)}
          </p>
        )}
      </div>
      <div className="flex max-w-full flex-wrap items-center justify-end gap-2">
        {children}
      </div>
    </div>
  );
}
