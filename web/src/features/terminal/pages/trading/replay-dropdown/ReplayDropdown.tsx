import { Select } from '../../../../../shared/ui/select/Select.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import './replay-dropdown.css';

export type ReplayDropdownOption = {
  value: string;
  label: string;
  caption?: string;
  group?: string;
};

export function ReplayDropdown({
  label,
  value,
  options,
  onChange,
  disabled,
  className,
  onArrowStep,
  restoreFocus = false,
  showChevron = false,
}: {
  label: string;
  value: string;
  options: readonly ReplayDropdownOption[];
  onChange: (value: string) => void;
  onArrowStep?: (direction: -1 | 1) => void;
  restoreFocus?: boolean;
  disabled?: boolean;
  className?: string;
  showChevron?: boolean;
}) {
  const text = useTerminalText();

  return (
    <Select
      label={text(label)}
      value={value}
      options={options.map((option) => ({
        ...option,
        label: text(option.label),
        ...(option.group ? { group: text(option.group) } : {}),
      }))}
      onChange={onChange}
      isDisabled={disabled}
      showIndicator={showChevron}
      restoreFocus={restoreFocus}
      onArrowStep={onArrowStep}
      labelHidden
      className="replay-dropdown"
      triggerClassName={['replay-dropdown__trigger', className].filter(Boolean).join(' ')}
      popoverClassName="replay-dropdown__popover"
    />
  );
}
