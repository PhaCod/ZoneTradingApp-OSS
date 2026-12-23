import { ControlInput } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import type { DrawingLine } from '../../constants.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import {
  DrawingColor,
  DrawingNumberField,
  DrawingSettingsRow as SettingsRow,
} from '../../drawing-settings-controls/DrawingSettingsControls.tsx';
import { ReplayDropdown } from '../../replay-dropdown/ReplayDropdown.tsx';

export function NoteStyleControls({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  const text = useTerminalText();
  const settings = drawing.noteSettings ?? {};
  const update = (value: Partial<NonNullable<DrawingLine['noteSettings']>>) =>
    patch({ noteSettings: { ...settings, ...value } });

  return (
    <>
      <SettingsRow label="Background color">
        <DrawingColor
          label={'Note background color'}
          value={settings.backgroundColor ?? drawing.color}
          onChange={(value) => update({ backgroundColor: value })}
        />
      </SettingsRow>
      <SettingsRow label="Text color">
        <DrawingColor
          label={'Note text color'}
          value={settings.textColor ?? drawing.textColor ?? '#ffffff'}
          onChange={(value) => update({ textColor: value })}
        />
      </SettingsRow>
      {(drawing.type === 'note' || drawing.type === 'price-note') && (
        <>
          <SettingsRow label="Connector line">
            <ControlInput
              type="checkbox"
              aria-label={text('Price note connector line')}
              checked={settings.showLine !== false}
              onChange={(e) => update({ showLine: e.target.checked })}
            />
          </SettingsRow>
          <SettingsRow label="Line color">
            <DrawingColor
              label={'Price note line color'}
              value={settings.lineColor ?? drawing.color}
              onChange={(value) => update({ lineColor: value })}
            />
          </SettingsRow>
        </>
      )}
      <SettingsRow label="Border">
        <ControlInput
          type="checkbox"
          aria-label={text('Note border')}
          checked={settings.showBorder === true}
          onChange={(e) => update({ showBorder: e.target.checked })}
        />
      </SettingsRow>
      {settings.showBorder && (
        <SettingsRow label="Border width">
          <DrawingNumberField
            label="Note border width"
            value={settings.borderWidth ?? 1}
            min={1}
            max={10}
            step={1}
            onChange={(borderWidth) => update({ borderWidth })}
            className="w-14"
          />
        </SettingsRow>
      )}
      <SettingsRow label="Label padding (px)">
        <DrawingNumberField
          label="Note label padding"
          value={settings.padding ?? 8}
          min={0}
          max={64}
          step={1}
          onChange={(padding) => update({ padding })}
          className="w-14"
        />
      </SettingsRow>
      {settings.showBorder && (
        <SettingsRow label="Border color">
          <DrawingColor
            label={'Note border color'}
            value={settings.borderColor ?? drawing.color}
            onChange={(value) => update({ borderColor: value })}
          />
        </SettingsRow>
      )}
      <SettingsRow label="Text alignment">
        <ReplayDropdown
          label="Text alignment"
          value={settings.textAlign ?? 'center'}
          options={['left', 'center', 'right'].map((value) => ({
            value,
            label: value,
          }))}
          onChange={(textAlign) =>
            update({ textAlign: textAlign as 'left' | 'center' | 'right' })
          }
          className="w-24"
        />
      </SettingsRow>
      {drawing.type === 'price-note' && (
        <SettingsRow label="Decimal places">
          <ReplayDropdown
            label="Decimal places"
            value={String(settings.decimalPlaces ?? 3)}
            options={Array.from({ length: 9 }, (_, value) => ({
              value: String(value),
              label: String(value),
            }))}
            onChange={(value) => update({ decimalPlaces: Number(value) })}
            className="w-20"
          />
        </SettingsRow>
      )}
    </>
  );
}
