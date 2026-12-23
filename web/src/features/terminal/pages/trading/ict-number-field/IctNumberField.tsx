import { useEffect, useState } from 'react';
import { ControlInput } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../../../shared/lib/cn.ts';

export function IctNumberField({
  label,
  value,
  min,
  max,
  step,
  onChange,
  className,
}: {
  label: string;
  value: number;
  min: number;
  max?: number;
  step: number;
  onChange: (value: number) => void;
  className?: string;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const n = draft.trim() ? Number(draft) : NaN;
    const next = Number.isFinite(n) ? Math.max(min, Math.min(max ?? Infinity, n)) : value;
    setDraft(String(next));
    onChange(next);
  };

  return (
    <ControlInput
      type="number"
      aria-label={label}
      value={draft}
      min={min}
      max={max}
      step={step}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
          e.currentTarget.blur();
        }
      }}
      className={cn(
        'h-7 w-24 rounded-sm border border-border bg-background px-2 text-xs outline-none focus:border-primary',
        className,
      )}
    />
  );
}
