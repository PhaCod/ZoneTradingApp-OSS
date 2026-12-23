import { ControlInput } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import type { DrawingLine } from '../../constants.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import {
  DrawingColor,
  DrawingSettingsRow as SettingsRow,
} from '../../drawing-settings-controls/DrawingSettingsControls.tsx';

export function MeasureStyleControls({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  const text = useTerminalText();
  const settings = drawing.measureSettings ?? {};
  const update = (value: Partial<NonNullable<DrawingLine['measureSettings']>>) =>
    patch({ measureSettings: { ...settings, ...value } });

  return (
    <>
      <SettingsRow label="Line color">
        <DrawingColor
          label={'Measure line color'}
          value={settings.lineColor ?? drawing.color}
          onChange={(value) => update({ lineColor: value })}
        />
      </SettingsRow>
      <SettingsRow label="Background">
        <ControlInput
          type="checkbox"
          aria-label={text('Measure background')}
          checked={settings.showBackground !== false}
          onChange={(e) => update({ showBackground: e.target.checked })}
        />
      </SettingsRow>
      {settings.showBackground !== false && (
        <SettingsRow label="Background color">
          <DrawingColor
            label={'Measure background color'}
            value={settings.backgroundColor ?? drawing.color}
            onChange={(value) => update({ backgroundColor: value })}
          />
        </SettingsRow>
      )}
      <SettingsRow label="Horizontal line">
        <ControlInput
          type="checkbox"
          aria-label={text('Measure horizontal line')}
          checked={settings.showHorizontal !== false}
          onChange={(e) => update({ showHorizontal: e.target.checked })}
        />
      </SettingsRow>
      <SettingsRow label="Vertical line">
        <ControlInput
          type="checkbox"
          aria-label={text('Measure vertical line')}
          checked={settings.showVertical !== false}
          onChange={(e) => update({ showVertical: e.target.checked })}
        />
      </SettingsRow>
      <SettingsRow label="Arrows">
        <ControlInput
          type="checkbox"
          aria-label={text('Measure arrows')}
          checked={settings.showArrows !== false}
          onChange={(e) => update({ showArrows: e.target.checked })}
        />
      </SettingsRow>
      {settings.showArrows !== false && (
        <SettingsRow label="Arrow color">
          <DrawingColor
            label={'Measure arrow color'}
            value={settings.arrowColor ?? drawing.color}
            onChange={(value) => update({ arrowColor: value })}
          />
        </SettingsRow>
      )}
    </>
  );
}
