import { ReplayDropdown } from '../../replay-dropdown/ReplayDropdown.tsx';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';

export function Select({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
}) {
  const text = useTerminalText();

  return (
    <ReplayDropdown
      label={text(label)}
      value={value}
      options={options.map((value) => ({ value, label: text(value) }))}
      onChange={onChange}
      restoreFocus
      className="max-w-44"
    />
  );
}
