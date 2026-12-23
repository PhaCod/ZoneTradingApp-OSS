import { ControlInput } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { DrawingSettingsRow as SettingsRow } from '../../drawing-settings-controls/DrawingSettingsControls.tsx';

export function NumRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number | undefined;
  onChange: (v: number) => void;
}) {
  const text = useTerminalText();

  return (
    <SettingsRow label={label}>
      <ControlInput
        type="number"
        aria-label={text(label)}
        step="any"
        value={value != null && Number.isFinite(value) ? value : ''}
        onChange={(e) => {
          const v = Number.parseFloat(e.target.value);
          if (Number.isFinite(v)) {
            onChange(v);
          }
        }}
        className="drawing-settings__number-input"
      />
    </SettingsRow>
  );
}
