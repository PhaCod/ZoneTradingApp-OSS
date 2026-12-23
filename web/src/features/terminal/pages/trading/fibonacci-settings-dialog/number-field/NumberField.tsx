import { useEffect, useState } from 'react';
import { ControlInput } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../../lib/utils.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { inputClass } from '../styles.ts';

export function NumberField({
  label,
  value,
  onChange,
  min = -Number.MAX_VALUE,
  max = Number.MAX_VALUE,
  step = 'any',
  className,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number | 'any';
  className?: string;
}) {
  const text = useTerminalText();
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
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
      value={draft}
      min={min}
      max={max}
      step={step}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      className={cn(inputClass, 'w-24 tabular-nums', className)}
    />
  );
}
