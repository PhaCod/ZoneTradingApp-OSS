import { useEffect, useState } from 'react';
import { ControlInput } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import type { IctInput } from '../../../lib/ict/settings.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';

export function IctNumericInput({
  value,
  item,
  onChange,
}: {
  value: number;
  item: IctInput;
  onChange: (value: number) => void;
}) {
  const text = useTerminalText();
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const parsed = draft.trim() ? Number(draft) : NaN;
    if (Number.isFinite(parsed)) {
      const normalized = Math.max(
        item.min ?? -Infinity,
        Math.min(item.max ?? Infinity, item.type === 'int' ? Math.round(parsed) : parsed),
      );
      setDraft(String(normalized));
      onChange(normalized);
    } else {
      setDraft(String(value));
    }
  };

  return (
    <ControlInput
      type="number"
      aria-label={`${text(item.label)} (${item.key})`}
      value={draft}
      min={item.min}
      max={item.max}
      step={item.step ?? (item.type === 'int' ? 1 : 'any')}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
          e.currentTarget.blur();
        }
      }}
      className="h-7 w-24 rounded-sm border border-border bg-background px-2 text-xs outline-none focus:border-primary"
    />
  );
}
