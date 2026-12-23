import { ControlInput } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import type { DrawingLine } from '../../constants.ts';
import { DrawingNumber } from '../../drawing-number-input/DrawingNumberInput.tsx';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { DrawingSettingsRow as SettingsRow } from '../../drawing-settings-controls/DrawingSettingsControls.tsx';

export function ExtendToggles({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  const text = useTerminalText();

  return (
    <>
      <SettingsRow label="Extend to chart edge">
        <div className="flex items-center gap-3">
          <label className="drawing-settings__option">
            <ControlInput
              aria-label={text('Left')}
              type="checkbox"
              checked={drawing.extendLeft ?? false}
              onChange={(e) => patch({ extendLeft: e.target.checked })}
            />
            {text('Left')}
          </label>
          <label className="drawing-settings__option">
            <ControlInput
              aria-label={text('Right')}
              type="checkbox"
              checked={drawing.extendRight ?? false}
              onChange={(e) =>
                patch({
                  extendRight: e.target.checked,
                  ...(e.target.checked ? { extendFromCurrent: false } : {}),
                })
              }
            />
            {text('Right')}
          </label>
        </div>
      </SettingsRow>
      <SettingsRow label="Extend from current bar">
        <ControlInput
          type="checkbox"
          aria-label={text('Extend from current bar')}
          checked={drawing.extendFromCurrent ?? false}
          onChange={(e) =>
            patch({
              extendFromCurrent: e.target.checked,
              ...(e.target.checked
                ? { extendRight: false, extendBars: drawing.extendBars ?? 15 }
                : {}),
            })
          }
        />
      </SettingsRow>
      {drawing.extendFromCurrent && (
        <SettingsRow label="Bars beyond current candle">
          <DrawingNumber
            label="Extend bars"
            value={drawing.extendBars ?? 15}
            min={0}
            max={5000}
            onChange={(extendBars) => patch({ extendBars: Math.round(extendBars) })}
          />
        </SettingsRow>
      )}
    </>
  );
}
