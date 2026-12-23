import {
  ColorPicker,
  Input,
  NumberField,
  Select,
  Switch,
} from '../../../../shared/ui/index.ts';
import type { JsonValue } from '../../../../shared/types/json.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { IndicatorInput } from '../../registry/types.ts';
import { indicatorInputLabel } from './labels.ts';
import './indicator-input.css';

export function IndicatorInputControl({
  input,
  value,
  onChange,
  inline = false,
}: {
  input: IndicatorInput;
  value: JsonValue;
  onChange: (value: JsonValue) => void;
  inline?: boolean;
}) {
  const { t } = useI18n();
  const label = indicatorInputLabel(input, t);
  if (input.kind === 'number') {
    return (
      <NumberField
        labelHidden={inline}
        label={label}
        value={typeof value === 'number' ? value : Number(input.defaultValue)}
        min={input.min}
        max={input.max}
        step={input.step}
        onChange={(next) => {
          if (Number.isFinite(next)) {
            onChange(next);
          }
        }}
      />
    );
  }
  if (input.kind === 'boolean') {
    return (
      <Switch
        labelHidden={inline}
        label={label}
        checked={value === true}
        onChange={onChange}
      />
    );
  }
  if (input.kind === 'select') {
    return (
      <Select
        className="indicator-input-select"
        popoverClassName="indicator-input-select-popover"
        labelHidden={inline}
        label={label}
        value={String(value)}
        options={(input.options ?? []).map(({ value: optionValue, label, labelKey }) => ({
          value: optionValue,
          label: labelKey ? t(labelKey) : label,
        }))}
        onChange={onChange}
      />
    );
  }
  if (input.kind === 'color') {
    return (
      <ColorPicker
        labelHidden={inline}
        label={label}
        value={String(value)}
        onChange={onChange}
      />
    );
  }

  return (
    <Input
      labelHidden={inline}
      label={label}
      value={String(value ?? '')}
      onChange={onChange}
    />
  );
}
