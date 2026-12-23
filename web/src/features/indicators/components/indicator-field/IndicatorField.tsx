import type { JsonValue } from '../../../../shared/types/json.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { IndicatorInput } from '../../registry/types.ts';
import { IndicatorInputControl } from '../indicator-input/IndicatorInputControl.tsx';
import { indicatorInputLabel } from '../indicator-input/labels.ts';
import './indicator-field.css';

export function IndicatorField({
  input,
  value,
  onChange,
}: {
  input: IndicatorInput;
  value: JsonValue;
  onChange: (value: JsonValue) => void;
}) {
  const { t } = useI18n();

  return (
    <div
      className={`indicator-field${input.kind === 'boolean' ? ' indicator-field--boolean' : ''}`}
    >
      <span className="indicator-field__label">{indicatorInputLabel(input, t)}</span>
      <div className="indicator-field__control">
        <IndicatorInputControl
          input={input}
          value={value}
          onChange={onChange}
          inline
        />
      </div>
    </div>
  );
}
