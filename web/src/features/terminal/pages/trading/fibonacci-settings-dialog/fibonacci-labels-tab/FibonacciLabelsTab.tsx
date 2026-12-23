import { ControlTextArea } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import type { FibSettings } from '../../../../lib/chart-plugins/drawing-tools/fibonacci.ts';
import { cn } from '../../../../lib/utils.ts';
import { TerminalText } from '../../../../i18n/TerminalText.tsx';
import { NumberField } from '../number-field/NumberField.tsx';
import { Color } from '../color/Color.tsx';
import { Toggle } from '../toggle/Toggle.tsx';
import { Row } from '../row/Row.tsx';
import { Section } from '../section/Section.tsx';
import { Select } from '../select/Select.tsx';
import { inputClass } from '../styles.ts';
import type { Props } from './types.ts';

export function FibonacciLabelsTab({ settings, config, text, drawing, patch }: Props) {
  return (
    <>
      <Section title="Contents">
        <Row label="Level labels">
          <Toggle
            label="Show labels"
            checked={settings.showLabels}
            onChange={(showLabels) => config({ showLabels })}
          />
        </Row>
        <div className="flex flex-wrap gap-5 py-3">
          <Toggle
            label="Show ratios"
            checked={settings.showValues}
            onChange={(showValues) => config({ showValues })}
          />
          <Toggle
            label="Show prices"
            checked={settings.showPrices}
            onChange={(showPrices) => config({ showPrices })}
          />
          <Toggle
            label="Show custom text"
            checked={settings.showText}
            onChange={(showText) => config({ showText })}
          />
        </div>
        <Row label="Value format">
          <Select
            label="Ratio format"
            value={settings.valueFormat}
            options={['ratio', 'percent']}
            onChange={(valueFormat) =>
              config({
                valueFormat: valueFormat as FibSettings['valueFormat'],
              })
            }
          />
        </Row>
        <Row label="Label layout">
          <Select
            label="Label layout"
            value={settings.labelLayout}
            options={['inline', 'stacked']}
            onChange={(labelLayout) =>
              config({
                labelLayout: labelLayout as FibSettings['labelLayout'],
              })
            }
          />
        </Row>
        <div className="py-3">
          <label
            className="mb-2 block text-[11px]"
            htmlFor="fib-label-template"
          >
            <TerminalText label={'Custom label format'} />
          </label>
          <ControlTextArea
            id="fib-label-template"
            aria-label={text('Custom Fibonacci label format')}
            rows={2}
            value={settings.labelFormat}
            onChange={(e) => config({ labelFormat: e.target.value })}
            placeholder={text('Leave empty for automatic labels')}
            className={cn(inputClass, 'h-auto w-full resize-y py-2')}
          />
          <p className="mt-1 text-[11px] text-muted-foreground">
            <TerminalText label={'Use'} /> {'{ratio}'}, {'{percent}'}, {'{price}'},{' '}
            {'{text}'}
            <TerminalText label={'; line breaks are supported.'} />
          </p>
        </div>
        <Row label="Decimal precision">
          <NumberField
            label="Ratio decimal places"
            value={settings.ratioPrecision}
            min={0}
            max={10}
            step={1}
            onChange={(ratioPrecision) =>
              config({ ratioPrecision: Math.round(ratioPrecision) })
            }
          />
          <Select
            label="Price decimal places"
            value={String(settings.pricePrecision)}
            options={['-1', '0', '1', '2', '3', '4', '5', '6', '8', '10', '12']}
            onChange={(value) => config({ pricePrecision: Number(value) })}
          />
        </Row>
        <p className="mt-1 text-[11px] text-muted-foreground">
          <TerminalText
            label={"Price precision −1 uses the symbol's own price format."}
          />
        </p>
        <Row label="Price axis labels">
          <Select
            label="Fibonacci price axis labels"
            value={settings.axisLabels}
            options={['off', 'selected', 'always']}
            onChange={(axisLabels) =>
              config({
                axisLabels: axisLabels as FibSettings['axisLabels'],
              })
            }
          />
        </Row>
      </Section>
      <Section title="Placement & typography">
        <Row label="Label color">
          <Color
            label="Master label color"
            value={drawing.textColor ?? drawing.color}
            onChange={(textColor) => patch({ textColor })}
          />
          <Toggle
            label="Use level colors for labels"
            checked={!drawing.textColor}
            onChange={(inherit) =>
              patch({
                textColor: inherit ? undefined : drawing.color,
              })
            }
          />
        </Row>
        <Row label="Horizontal position">
          <Select
            label="Label horizontal position"
            value={settings.labelHorizontal}
            options={['left', 'center', 'right', 'outside-left', 'outside-right']}
            onChange={(labelHorizontal) =>
              config({
                labelHorizontal: labelHorizontal as FibSettings['labelHorizontal'],
              })
            }
          />
        </Row>
        <Row label="Vertical position">
          <Select
            label="Label vertical position"
            value={settings.labelVertical}
            options={['above', 'middle', 'below']}
            onChange={(labelVertical) =>
              config({
                labelVertical: labelVertical as FibSettings['labelVertical'],
              })
            }
          />
        </Row>
        <Row label="Label offsets (px)">
          <NumberField
            label="Label horizontal offset"
            value={settings.labelOffsetX}
            min={-500}
            max={500}
            onChange={(labelOffsetX) => config({ labelOffsetX })}
          />
          <NumberField
            label="Label vertical offset"
            value={settings.labelOffsetY}
            min={-500}
            max={500}
            onChange={(labelOffsetY) => config({ labelOffsetY })}
          />
        </Row>
        <Row label="Label spacing (px)">
          <NumberField
            label="Label padding"
            value={settings.labelPadding}
            min={0}
            max={40}
            onChange={(labelPadding) => config({ labelPadding })}
          />
          <Toggle
            label="Avoid overlapping labels"
            checked={settings.avoidLabelOverlap}
            onChange={(avoidLabelOverlap) => config({ avoidLabelOverlap })}
          />
        </Row>
        <Row label="Font">
          <Select
            label="Fibonacci font family"
            value={settings.fontFamily}
            options={['Arial', 'monospace', 'serif']}
            onChange={(fontFamily) =>
              config({
                fontFamily: fontFamily as FibSettings['fontFamily'],
              })
            }
          />
          <NumberField
            label="Fibonacci font size"
            value={settings.fontSize}
            min={6}
            max={48}
            step={0.5}
            onChange={(fontSize) => config({ fontSize })}
          />
        </Row>
        <Row label="Text style">
          <Toggle
            label="Bold labels"
            checked={settings.bold}
            onChange={(bold) => config({ bold })}
          />
          <Toggle
            label="Italic labels"
            checked={settings.italic}
            onChange={(italic) => config({ italic })}
          />
        </Row>
        <Row label="Label background">
          <Color
            label="Label background color"
            value={settings.labelBackgroundColor}
            onChange={(labelBackgroundColor) => config({ labelBackgroundColor })}
          />
          <Toggle
            label="Label background"
            checked={settings.labelBackground}
            onChange={(labelBackground) => config({ labelBackground })}
          />
        </Row>
        <Row label="Background opacity (%)">
          <NumberField
            label="Label background opacity"
            value={settings.labelBackgroundOpacity * 100}
            min={0}
            max={100}
            onChange={(labelBackgroundOpacity) =>
              config({
                labelBackgroundOpacity: labelBackgroundOpacity / 100,
              })
            }
          />
        </Row>
        <Row label="Label outline">
          <Toggle
            label="Label border"
            checked={settings.labelBorder}
            onChange={(labelBorder) => config({ labelBorder })}
          />
        </Row>
      </Section>
    </>
  );
}
