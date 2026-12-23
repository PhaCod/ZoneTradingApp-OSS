import { ControlInput } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { pathPattern } from '../../../../lib/chart-plugins/drawing-tools/pathPatterns.ts';
import type { DrawingLine } from '../../constants.ts';
import { DrawingNumber } from '../../drawing-number-input/DrawingNumberInput.tsx';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { DrawingSettingsRow as SettingsRow } from '../../drawing-settings-controls/DrawingSettingsControls.tsx';
import { ReplayDropdown } from '../../replay-dropdown/ReplayDropdown.tsx';
import { TextSettings } from '../text-settings/TextSettings.tsx';

export function TrendlineTextSettings({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (patch: Partial<DrawingLine>) => void;
}) {
  const text = useTerminalText();
  const select = (
    label: string,
    value: string,
    values: string[],
    pick: (value: string) => void,
  ) => (
    <SettingsRow label={label}>
      <ReplayDropdown
        label={label}
        value={value}
        options={values.map((value) => ({ value, label: value }))}
        onChange={pick}
        restoreFocus
        className="w-32"
      />
    </SettingsRow>
  );

  return (
    <>
      <TextSettings
        drawing={drawing}
        patch={patch}
      />
      {select(
        'Font family',
        drawing.fontFamily ?? 'Arial',
        ['Arial', 'monospace', 'serif'],
        (value) => patch({ fontFamily: value as DrawingLine['fontFamily'] }),
      )}
      {select(
        'Text alignment',
        drawing.textAlign ?? 'center',
        ['left', 'center', 'right'],
        (value) => patch({ textAlign: value as DrawingLine['textAlign'] }),
      )}
      {select(
        'Text position',
        drawing.textPosition ?? (pathPattern(drawing) ? 'auto' : 'above'),
        [...(pathPattern(drawing) ? ['auto'] : []), 'above', 'middle', 'below'],
        (value) =>
          patch({
            textPosition:
              value === 'auto' ? undefined : (value as DrawingLine['textPosition']),
          }),
      )}
      <SettingsRow label="Rotate text along line">
        <ControlInput
          type="checkbox"
          aria-label={text('Rotate text along line')}
          checked={drawing.textAlongLine ?? true}
          onChange={(e) => patch({ textAlongLine: e.target.checked })}
        />
      </SettingsRow>
      <SettingsRow label="Underline">
        <ControlInput
          type="checkbox"
          aria-label={text('Underline trendline text')}
          checked={drawing.underline ?? false}
          onChange={(e) => patch({ underline: e.target.checked })}
        />
      </SettingsRow>
      <SettingsRow label="Text horizontal offset (px)">
        <DrawingNumber
          label="Drawing text horizontal offset"
          value={drawing.textOffsetX ?? 0}
          min={-500}
          max={500}
          onChange={(textOffsetX) => patch({ textOffsetX })}
        />
      </SettingsRow>
      <SettingsRow label="Text vertical offset (px)">
        <DrawingNumber
          label="Drawing text vertical offset"
          value={drawing.textOffsetY ?? 0}
          min={-500}
          max={500}
          onChange={(textOffsetY) => patch({ textOffsetY })}
        />
      </SettingsRow>
    </>
  );
}
