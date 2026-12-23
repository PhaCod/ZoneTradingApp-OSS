import { useEffect, useRef, useState } from 'react';
import { ControlInput } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../lib/utils.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';

/** Commit before a chart pointer event can deselect and unmount the toolbar. */
export function DrawingNumber({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  className,
  plain = false,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  className?: string;
  plain?: boolean;
  disabled?: boolean;
}) {
  const text = useTerminalText();
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(String(value));
  const pending = useRef({ draft: String(value), dirty: false });
  const latest = useRef({ value, min, max, onChange });
  latest.current = { value, min, max, onChange };
  useEffect(() => {
    if (pending.current.dirty) {
      return;
    }
    pending.current.draft = String(value);
    setDraft(String(value));
  }, [value]);
  const commit = () => {
    if (!pending.current.dirty) {
      return;
    }
    const { value: original, min: lower, max: upper, onChange: save } = latest.current;
    const parsed = pending.current.draft.trim()
      ? Number(pending.current.draft.replace(',', '.'))
      : NaN;
    const next = Number.isFinite(parsed)
      ? Math.max(lower, Math.min(upper, parsed))
      : original;
    pending.current = { draft: String(next), dirty: false };
    setDraft(String(next));
    if (next !== original) {
      save(next);
    }
  };
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => {
    const element = input.current;
    if (!element) {
      return;
    }
    const document = element.ownerDocument;
    const outside = (event: PointerEvent) => {
      if (event.target !== element) {
        commitRef.current();
      }
    };
    const focus = () => document.addEventListener('pointerdown', outside, true);
    const blur = () => document.removeEventListener('pointerdown', outside, true);
    element.addEventListener('focus', focus);
    element.addEventListener('blur', blur);
    if (document.activeElement === element) {
      focus();
    }

    return () => {
      blur();
      element.removeEventListener('focus', focus);
      element.removeEventListener('blur', blur);
    };
  }, []);

  return (
    <ControlInput
      ref={input}
      type={plain ? 'text' : 'number'}
      inputMode="decimal"
      aria-label={text(label)}
      value={draft}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onChange={(event) => {
        pending.current = { draft: event.target.value, dirty: true };
        setDraft(event.target.value);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
          event.currentTarget.blur();
        }
      }}
      className={cn(
        'h-6 w-16 rounded-sm border border-border bg-background px-1.5 text-[11px] outline-none',
        className,
      )}
    />
  );
}
