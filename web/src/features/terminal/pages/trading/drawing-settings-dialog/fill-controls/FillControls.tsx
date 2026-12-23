import type { DrawingLine } from '../../constants.ts';
import {
  DrawingColor,
  DrawingNumberField,
  DrawingSettingsRow as SettingsRow,
} from '../../drawing-settings-controls/DrawingSettingsControls.tsx';

export function FillControls({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  return (
    <SettingsRow label="Fill">
      <DrawingColor
        label="Drawing fill color"
        value={drawing.fillColor ?? drawing.color}
        onChange={(fillColor) => patch({ fillColor })}
      />
      <DrawingNumberField
        label="Drawing fill opacity"
        value={Math.round((drawing.fillOpacity ?? 0.14) * 100)}
        min={0}
        max={100}
        step={1}
        onChange={(value) => patch({ fillOpacity: value / 100 })}
        className="w-14"
      />
    </SettingsRow>
  );
}
