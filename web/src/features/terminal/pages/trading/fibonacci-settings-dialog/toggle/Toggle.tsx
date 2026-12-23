import { ControlInput } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';

export function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  const text = useTerminalText();

  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-foreground">
      <ControlInput
        type="checkbox"
        aria-label={text(label)}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-3.5 min-h-0 w-3.5 min-w-0 accent-primary"
      />
      {text(label)}
    </label>
  );
}
