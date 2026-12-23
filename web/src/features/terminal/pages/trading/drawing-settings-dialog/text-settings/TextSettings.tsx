import { ControlTextArea } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import type { DrawingLine } from '../../constants.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { DrawingSettingsRow as SettingsRow } from '../../drawing-settings-controls/DrawingSettingsControls.tsx';
import { ReplayDropdown } from '../../replay-dropdown/ReplayDropdown.tsx';
import { TextFormatBar } from '../text-format-bar/TextFormatBar.tsx';
import { TextToggleRow } from '../text-toggle-row/TextToggleRow.tsx';
import { NoteStyleControls } from '../note-style-controls/NoteStyleControls.tsx';

export function TextSettings({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  const text = useTerminalText();

  return (
    <div className="drawing-settings__text-content">
      <TextFormatBar
        drawing={drawing}
        patch={patch}
      />
      <ControlTextArea
        value={drawing.text ?? ''}
        aria-label={text('Drawing text')}
        onChange={(e) => patch({ text: e.target.value })}
        placeholder={text('Text')}
        rows={5}
        style={{
          fontWeight: drawing.bold ? 700 : 400,
          fontStyle: drawing.italic ? 'italic' : 'normal',
        }}
        className="drawing-settings__text-area min-h-[96px]"
      />
      <TextToggleRow
        label="Background"
        enabled={Boolean(drawing.textBg)}
        color={drawing.textBgColor ?? ''}
        fallback="#1e222d"
        onToggle={(textBg) => patch({ textBg })}
        onColor={(textBgColor) => patch({ textBgColor, textBg: true })}
      />
      <TextToggleRow
        label="Border"
        enabled={Boolean(drawing.textBorder)}
        color={drawing.textBorderColor ?? ''}
        fallback={drawing.color}
        onToggle={(textBorder) => patch({ textBorder })}
        onColor={(textBorderColor) => patch({ textBorderColor, textBorder: true })}
      />
      {(drawing.type === 'text' ||
        drawing.type === 'note' ||
        drawing.type === 'price-note') && (
        <SettingsRow label="Font family">
          <ReplayDropdown
            label="Font family"
            value={drawing.fontFamily ?? 'default'}
            options={[
              { value: 'default', label: 'Default' },
              { value: 'Arial', label: 'Arial' },
              { value: 'monospace', label: 'Monospace' },
              { value: 'serif', label: 'Serif' },
            ]}
            onChange={(value) =>
              patch({
                fontFamily:
                  value === 'default'
                    ? undefined
                    : (value as NonNullable<DrawingLine['fontFamily']>),
              })
            }
            restoreFocus
            className="w-32"
          />
        </SettingsRow>
      )}
      {(drawing.type === 'note' || drawing.type === 'price-note') && (
        <NoteStyleControls
          drawing={drawing}
          patch={patch}
        />
      )}
    </div>
  );
}
