import type { FibSettings } from '../../../../lib/chart-plugins/drawing-tools/fibonacci.ts';
import type { DrawingLine } from '../../constants.ts';
import { NumberField } from '../number-field/NumberField.tsx';
import { Color } from '../color/Color.tsx';
import { Toggle } from '../toggle/Toggle.tsx';
import { Row } from '../row/Row.tsx';
import { Section } from '../section/Section.tsx';
import { Select } from '../select/Select.tsx';
import { lineStyles, fillStyles } from '../styles.ts';
import type { Props } from './types.ts';

export function FibonacciStyleTab({ settings, config, drawing, patch }: Props) {
  return (
    <>
      <Section title="Calculation & extent">
        <Row label="Calculation scale">
          <Select
            label="Fibonacci calculation"
            value={settings.scale}
            options={['linear', 'log']}
            onChange={(scale) => config({ scale: scale as FibSettings['scale'] })}
          />
        </Row>
        <Row label="Reverse levels">
          <Toggle
            label="Reverse levels"
            checked={settings.reverse}
            onChange={(reverse) => config({ reverse })}
          />
        </Row>
        <Row label="Extend lines">
          <Toggle
            label="Extend left"
            checked={settings.extendLeft}
            onChange={(extendLeft) => config({ extendLeft })}
          />
          <Toggle
            label="Extend right"
            checked={settings.extendRight}
            onChange={(extendRight) =>
              config({
                extendRight,
                ...(extendRight ? { extendFromCurrent: false } : {}),
              })
            }
          />
        </Row>
        <Row
          label="Follow current bar"
          hint="Project levels to the latest candle plus a fixed number of bars"
        >
          <Toggle
            label="Follow current bar"
            checked={settings.extendFromCurrent}
            onChange={(extendFromCurrent) =>
              config({
                extendFromCurrent,
                ...(extendFromCurrent ? { extendRight: false } : {}),
              })
            }
          />
        </Row>
        {settings.extendFromCurrent && (
          <Row label="Bars beyond current candle">
            <NumberField
              label="Fibonacci extension bars"
              value={settings.extendBars}
              min={0}
              max={5000}
              step={1}
              onChange={(extendBars) => config({ extendBars: Math.round(extendBars) })}
            />
          </Row>
        )}
      </Section>
      <Section title="Master level style">
        <Row label="Level lines">
          <Toggle
            label="Show level lines"
            checked={settings.showLines}
            onChange={(showLines) => config({ showLines })}
          />
        </Row>
        <Row
          label="Base color"
          hint="Custom level colors take priority; they are never mixed with this color"
        >
          <Color
            label="Master Fibonacci color"
            value={drawing.color}
            onChange={(color) => patch({ color })}
          />
          <Toggle
            label="Use master color as default"
            checked={settings.singleColor}
            onChange={(singleColor) => config({ singleColor })}
          />
        </Row>
        <Row
          label="Line width / pattern"
          hint="Per-level overrides take priority"
        >
          <NumberField
            label="Master Fibonacci width"
            value={drawing.width ?? 1}
            min={0.1}
            max={10}
            step={0.1}
            onChange={(width) => patch({ width })}
          />
          <Select
            label="Master Fibonacci line style"
            value={drawing.lineStyle ?? 'solid'}
            options={lineStyles}
            onChange={(lineStyle) =>
              patch({
                lineStyle: lineStyle as DrawingLine['lineStyle'],
              })
            }
          />
        </Row>
        <Row label="Line opacity (%)">
          <NumberField
            label="Master Fibonacci opacity"
            value={(drawing.opacity ?? 1) * 100}
            min={0}
            max={100}
            onChange={(opacity) => patch({ opacity: opacity / 100 })}
          />
        </Row>
      </Section>
      <Section title="Bands">
        <Row label="Background bands">
          <Toggle
            label="Show background bands"
            checked={settings.showFills}
            onChange={(showFills) => config({ showFills })}
          />
        </Row>
        <Row label="Band style">
          <Select
            label="Band style"
            value={settings.fillStyle}
            options={fillStyles}
            onChange={(fillStyle) =>
              config({
                fillStyle: fillStyle as FibSettings['fillStyle'],
              })
            }
          />
        </Row>
        <Row label="Band opacity (%)">
          <NumberField
            label="Band opacity"
            value={settings.fillOpacity * 100}
            min={0}
            max={100}
            onChange={(fillOpacity) => config({ fillOpacity: fillOpacity / 100 })}
          />
        </Row>
        <Row label="Gradient direction">
          <Select
            label="Gradient direction"
            value={settings.gradientDirection}
            options={['vertical', 'horizontal']}
            onChange={(gradientDirection) =>
              config({
                gradientDirection: gradientDirection as FibSettings['gradientDirection'],
              })
            }
          />
        </Row>
      </Section>
      <Section title="Anchor trend line">
        <Row label="Trend line">
          <Toggle
            label="Show anchor trend line"
            checked={settings.showTrendLine}
            onChange={(showTrendLine) => config({ showTrendLine })}
          />
        </Row>
        <Row label="Color / width">
          <Color
            label="Anchor line color"
            value={settings.trendColor}
            onChange={(trendColor) => config({ trendColor })}
          />
          <NumberField
            label="Anchor line width"
            value={settings.trendWidth}
            min={0.1}
            max={10}
            step={0.1}
            onChange={(trendWidth) => config({ trendWidth })}
          />
        </Row>
        <Row label="Pattern / opacity (%)">
          <Select
            label="Anchor line style"
            value={settings.trendStyle}
            options={lineStyles}
            onChange={(trendStyle) =>
              config({
                trendStyle: trendStyle as FibSettings['trendStyle'],
              })
            }
          />
          <NumberField
            label="Anchor line opacity"
            value={settings.trendOpacity * 100}
            min={0}
            max={100}
            onChange={(trendOpacity) => config({ trendOpacity: trendOpacity / 100 })}
          />
        </Row>
      </Section>
    </>
  );
}
