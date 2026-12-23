import type { ReactNode } from 'react';
import {
  ControlButton,
  ControlInput,
  ControlTextArea,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import {
  getRectangleSettings,
  type RectangleSettings,
} from '../../../lib/chart-plugins/drawing-tools/rectangleSettings.ts';
import type { IctStyle } from '../../../lib/ict/appearance.ts';
import { ictBoxDrawing, type IctBoxStyle } from '../../../lib/ict/boxAppearance.ts';
import { ictLineDefaults } from '../../../lib/ict/lineDefaults.ts';
import type { IctValue } from '../../../lib/ict/settings.ts';
import { IctNumberField } from '../ict-number-field/IctNumberField.tsx';
import { ReplayDropdown } from '../replay-dropdown/ReplayDropdown.tsx';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

export function IctFvgAppearanceEditor({
  style,
  inputs,
  styleKey = 'fvgBull',
  onChange,
  detailsOnly = false,
}: {
  style: IctStyle;
  inputs: Record<string, IctValue>;
  styleKey?: string;
  onChange: (patch: Partial<IctStyle>) => void;
  detailsOnly?: boolean;
}) {
  const source = ictLineDefaults(styleKey, inputs);
  const d = ictBoxDrawing(
    {
      id: 'preview',
      x1: 0,
      x2: 1,
      top: 1,
      bottom: 0,
      color: source.color,
      textColor: String(inputs.imbTextColor ?? '#ffffff'),
      textSize: source.size,
    },
    style,
    inputs.showMidline
      ? {
          id: 'preview:mid',
          x1: 0,
          x2: 1,
          y1: 0.5,
          y2: 0.5,
          color: String(inputs.midlineColor ?? '#787b86'),
          width: 1,
          style: 'dashed',
        }
      : undefined,
  );
  const s = getRectangleSettings(d);
  const box = (values: IctBoxStyle) => onChange({ box: values });
  const rectangle = (values: Partial<RectangleSettings>) =>
    box({ rectangleSettings: values });
  const row = (label: string, control: ReactNode) => (
    <div className="flex min-h-10 items-center justify-between gap-3 border-b border-border/40 py-1.5">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      {control}
    </div>
  );
  const toggle = (label: string, checked: boolean, change: (value: boolean) => void) =>
    row(
      label,
      <ControlInput
        type="checkbox"
        aria-label={label}
        checked={checked}
        onChange={(e) => change(e.target.checked)}
        className="accent-primary"
      />,
    );
  const color = (label: string, value: string, change: (value: string) => void) =>
    row(
      label,
      <ControlInput
        type="color"
        aria-label={label}
        value={value.slice(0, 7)}
        onChange={(e) => change(e.target.value)}
        className="h-7 w-9 rounded-sm border border-border bg-background p-0.5"
      />,
    );
  const number = (
    label: string,
    value: number,
    min: number,
    max: number,
    change: (value: number) => void,
    step = 0.5,
  ) =>
    row(
      label,
      <IctNumberField
        label={label}
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={change}
      />,
    );
  const select = (
    label: string,
    value: string,
    values: string[],
    change: (value: string) => void,
  ) =>
    row(
      label,
      <ReplayDropdown
        label={label}
        value={value}
        options={values.map((value) => ({
          value,
          label: value[0]!.toUpperCase() + value.slice(1),
        }))}
        onChange={change}
        className="w-32"
        restoreFocus
      />,
    );
  const heading = (text: string) => (
    <h4 className="pb-1 pt-4 text-xs font-medium">{text}</h4>
  );

  return (
    <div>
      {heading('Box background & border')}
      {toggle('Show box background', s.showFill, (showFill) => rectangle({ showFill }))}
      {color('Box background color', d.fillColor!, (fillColor) => box({ fillColor }))}
      {number(
        'Box background opacity (%)',
        d.fillOpacity! * 100,
        0,
        100,
        (value) => box({ fillOpacity: value / 100 }),
        1,
      )}
      {select('Box fill style', s.fillStyle, ['solid', 'gradient'], (value) =>
        rectangle({ fillStyle: value as RectangleSettings['fillStyle'] }),
      )}
      {s.fillStyle === 'gradient' &&
        color('Box gradient color', s.fillColor2, (fillColor2) =>
          rectangle({ fillColor2 }),
        )}
      {number('Box corner radius (px)', s.cornerRadius, 0, 100, (cornerRadius) =>
        rectangle({ cornerRadius }),
      )}
      {toggle('Show box border', s.showBorder, (showBorder) => rectangle({ showBorder }))}
      {!detailsOnly &&
        color('Box border color', d.color, (borderColor) => box({ borderColor }))}
      {number(
        'Box border / CE opacity (%)',
        d.opacity! * 100,
        0,
        100,
        (value) => box({ opacity: value / 100 }),
        1,
      )}
      {!detailsOnly && (
        <>
          {number(
            'Box border width (px)',
            d.width!,
            0.1,
            10,
            (lineWidth) => onChange({ lineWidth }),
            0.1,
          )}
          {select(
            'Box border pattern',
            d.lineStyle!,
            ['solid', 'dashed', 'dotted', 'dash-dot'],
            (value) => onChange({ linePattern: value as IctStyle['linePattern'] }),
          )}
        </>
      )}
      {heading('CE midline')}
      {toggle('Show CE midline', s.showCenterLine, (showCenterLine) =>
        rectangle({ showCenterLine }),
      )}
      {color('CE midline color', s.centerLineColor, (centerLineColor) =>
        rectangle({ centerLineColor }),
      )}
      {number(
        'CE midline width (px)',
        s.centerLineWidth,
        0.1,
        10,
        (centerLineWidth) => rectangle({ centerLineWidth }),
        0.1,
      )}
      {select(
        'CE midline pattern',
        s.centerLineStyle,
        ['solid', 'dashed', 'dotted', 'dash-dot'],
        (value) =>
          rectangle({
            centerLineStyle: value as RectangleSettings['centerLineStyle'],
          }),
      )}
      <p className="pt-2 text-[10px] text-muted-foreground">
        <TerminalText
          label={'CE leaves space around text when their positions overlap.'}
        />
      </p>
      {heading('Text')}
      {toggle('Show box text', style.showText, (showText) => onChange({ showText }))}
      <label className="mt-2 block text-[11px] text-muted-foreground">
        <TerminalText label={'Custom box text'} />
        <ControlTextArea
          aria-label="Custom box text"
          value={style.labelText ?? ''}
          placeholder="Use input label / volume"
          rows={2}
          onChange={(e) => onChange({ labelText: e.target.value })}
          className="mt-2 w-full rounded-sm border border-border bg-background p-2 text-xs"
        />
      </label>
      <ControlButton
        type="button"
        className="py-1 text-[10px] text-muted-foreground hover:text-foreground"
        onClick={() => onChange({ labelText: null })}
      >
        <TerminalText label={'Use input label / volume'} />
      </ControlButton>
      {color('Box text color', d.textColor!, (textColor) => onChange({ textColor }))}
      {!detailsOnly &&
        number('Box text size (px)', d.fontSize!, 6, 64, (fontSize) =>
          onChange({ fontSize }),
        )}
      {select(
        'Box font family',
        d.fontFamily ?? 'Arial',
        ['Arial', 'monospace', 'serif'],
        (value) => box({ fontFamily: value as IctBoxStyle['fontFamily'] }),
      )}
      {toggle('Bold box text', d.bold ?? false, (bold) => box({ bold }))}
      {toggle('Italic box text', d.italic ?? false, (italic) => box({ italic }))}
      {toggle('Underline box text', d.underline ?? false, (underline) =>
        box({ underline }),
      )}
      {heading('Text placement')}
      {select(
        'Box horizontal alignment',
        d.textAlign!,
        ['left', 'center', 'right'],
        (value) => onChange({ textAlign: value as IctStyle['textAlign'] }),
      )}
      {select(
        'Box vertical alignment',
        s.textVertical,
        ['top', 'middle', 'bottom'],
        (value) =>
          rectangle({
            textVertical: value as RectangleSettings['textVertical'],
          }),
      )}
      {select(
        'Box text position',
        s.textPlacement,
        ['inside', 'above', 'below'],
        (value) =>
          rectangle({
            textPlacement: value as RectangleSettings['textPlacement'],
          }),
      )}
      {number('Box text padding (px)', s.textPadding, 0, 100, (textPadding) =>
        rectangle({ textPadding }),
      )}
      {number('Box text horizontal offset (px)', style.offsetX, -500, 500, (offsetX) =>
        onChange({ offsetX }),
      )}
      {number('Box text vertical offset (px)', style.offsetY, -500, 500, (offsetY) =>
        onChange({ offsetY }),
      )}
      {toggle('Wrap box text', s.wrapText, (wrapText) => rectangle({ wrapText }))}
      {toggle('Fit text inside box', s.autoFitText, (autoFitText) =>
        rectangle({ autoFitText }),
      )}
      {toggle('Clip text to box', s.clipText, (clipText) => rectangle({ clipText }))}
      {heading('Text background & border')}
      {toggle('Box text background', d.textBg ?? false, (textBg) => box({ textBg }))}
      {color('Box text background color', d.textBgColor!, (textBgColor) =>
        box({ textBgColor }),
      )}
      {number(
        'Box text background opacity (%)',
        s.textBackgroundOpacity * 100,
        0,
        100,
        (value) => rectangle({ textBackgroundOpacity: value / 100 }),
        1,
      )}
      {toggle('Box text border', d.textBorder ?? false, (textBorder) =>
        box({ textBorder }),
      )}
      {color('Box text border color', d.textBorderColor!, (textBorderColor) =>
        box({ textBorderColor }),
      )}
    </div>
  );
}
