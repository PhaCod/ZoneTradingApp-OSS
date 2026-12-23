import { ControlButton } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../../lib/utils.ts';
import type { DrawingLine } from '../../constants.ts';
import { DrawingNumber } from '../../drawing-number-input/DrawingNumberInput.tsx';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { DrawingColor } from '../../drawing-settings-controls/DrawingSettingsControls.tsx';

export function TextFormatBar({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  const text = useTerminalText();
  const toggle = 'drawing-settings__format-button';
  const on = 'bg-primary/20 text-primary border-primary/40';

  return (
    <div className="drawing-settings__format-bar">
      <DrawingColor
        label="Drawing text color"
        value={
          drawing.type === 'text' ? drawing.color : (drawing.textColor ?? drawing.color)
        }
        onChange={(color) =>
          patch(drawing.type === 'text' ? { color } : { textColor: color })
        }
      />
      <DrawingNumber
        label="Drawing font size"
        value={drawing.fontSize ?? 12}
        min={1}
        max={96}
        step={0.5}
        onChange={(fontSize) => patch({ fontSize })}
      />
      <ControlButton
        type="button"
        title={text('Bold')}
        aria-label={text('Bold')}
        onClick={() => patch({ bold: !drawing.bold })}
        className={cn(toggle, 'font-bold', drawing.bold && on)}
      >
        B
      </ControlButton>
      <ControlButton
        type="button"
        title={text('Italic')}
        aria-label={text('Italic')}
        onClick={() => patch({ italic: !drawing.italic })}
        className={cn(toggle, 'italic font-serif', drawing.italic && on)}
      >
        I
      </ControlButton>
    </div>
  );
}
