import type { ReactNode } from 'react';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';

export function Section({ title, children }: { title: string; children: ReactNode }) {
  const text = useTerminalText();

  return (
    <section className="drawing-settings__section">
      <h3 className="drawing-settings__section-title">{text(title)}</h3>
      {children}
    </section>
  );
}
