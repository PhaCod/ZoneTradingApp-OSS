import { useEffect, useState } from 'react';
import { ControlInput } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../../lib/utils.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { input } from '../styles.ts';

export function NumberField({
  label,
  value,
  onChange,
  min = -Number.MAX_VALUE,
  max = Number.MAX_VALUE,
  step = 'any',
  className,
  decimals,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  min?: number;
  max?: number;
  step?: number | 'any';
  className?: string;
  decimals?: number;
}) {
  const text = useTerminalText();
  const display =
    decimals == null
      ? String(value)
      : String(Number(value.toFixed(Math.min(12, Math.max(0, decimals)))));
  const [draft, setDraft] = useState(display);
  useEffect(() => setDraft(display), [display]);
  const commit = () => {
    if (draft === display) {
      return;
    }
    const parsed = draft.trim() ? Number(draft) : NaN;
    const next = Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : value;
    setDraft(String(next));
    if (next !== value) {
      onChange(next);
    }
  };

  return (
    <ControlInput
      type="number"
      aria-label={text(label)}
      min={min}
      max={max}
      step={step}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      className={cn(input, 'w-28 tabular-nums', className)}
    />
  );
}
