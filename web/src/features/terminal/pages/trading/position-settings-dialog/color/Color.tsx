import { ControlInput } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';

export function Color({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (color: string) => void;
}) {
  const text = useTerminalText();

  return (
    <ControlInput
      type="color"
      aria-label={text(label)}
      title={text(label)}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="h-6 min-h-0 w-7 min-w-0 cursor-pointer rounded border border-border bg-transparent p-0.5"
    />
  );
}
