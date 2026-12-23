import { ControlInput } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import type { PositionSettings } from '../../../../lib/chart-plugins/drawing-tools/positionSettings.ts';
import { cn } from '../../../../lib/utils.ts';
import { NumberField } from '../number-field/NumberField.tsx';
import { Color } from '../color/Color.tsx';
import { Toggle } from '../toggle/Toggle.tsx';
import { Row } from '../row/Row.tsx';
import { Section } from '../section/Section.tsx';
import { Select } from '../select/Select.tsx';
import { input } from '../styles.ts';
import type { Props } from './types.ts';

export function PositionLabelsTab({ drawing, patch, s, config, text }: Props) {
  return (
    <>
      <Section title="Performance labels">
        <Row label="Show statistics">
          <Toggle
            label="Show position statistics"
            checked={drawing.showPositionStats !== false}
            onChange={(showPositionStats) => patch({ showPositionStats })}
          />
        </Row>
        <Row label="Show labels when">
          <Select
            label="Position label visibility"
            value={s.statsVisibility}
            options={['selected', 'hover', 'always', 'off']}
            onChange={(statsVisibility) =>
              config({
                statsVisibility: statsVisibility as PositionSettings['statsVisibility'],
              })
            }
          />
        </Row>
        <Row label="Detail level">
          <Select
            label="Position stats format"
            value={s.statsFormat}
            options={['full', 'compact', 'minimal']}
            onChange={(statsFormat) =>
              config({
                statsFormat: statsFormat as PositionSettings['statsFormat'],
              })
            }
          />
        </Row>
        <div className="grid grid-cols-2 gap-3 py-3">
          {(
            [
              ['Prices', 'showPrice'],
              ['Percent change', 'showPercent'],
              ['Ticks', 'showTicks'],
              ['Profit / loss amounts', 'showCash'],
              ['Quantity', 'showQuantity'],
              ['Risk/reward', 'showRiskReward'],
              ['Closing balance', 'showBalance'],
              ['Current P&L', 'showPnl'],
              ['Trade status', 'showStatus'],
            ] as const
          ).map(([label, key]) => (
            <Toggle
              key={key}
              label={label}
              checked={s[key]}
              onChange={(value) => config({ [key]: value })}
            />
          ))}
        </div>
      </Section>
      <Section title="Typography & layout">
        <Row label="Text color / font size">
          <Color
            label="Position text color"
            value={s.textColor}
            onChange={(textColor) => config({ textColor })}
          />
          <NumberField
            label="Position font size"
            value={s.fontSize}
            min={6}
            max={32}
            step={0.5}
            onChange={(fontSize) => config({ fontSize })}
          />
        </Row>
        <Row label="Font">
          <Select
            label="Position font family"
            value={s.fontFamily}
            options={['Arial', 'monospace', 'serif']}
            onChange={(fontFamily) =>
              config({
                fontFamily: fontFamily as PositionSettings['fontFamily'],
              })
            }
          />
          <Toggle
            label="Bold position labels"
            checked={s.bold}
            onChange={(bold) => config({ bold })}
          />
        </Row>
        <Row label="Label alignment">
          <Select
            label="Position label alignment"
            value={s.labelPosition}
            options={['center', 'left', 'right', 'outside-right']}
            onChange={(labelPosition) =>
              config({
                labelPosition: labelPosition as PositionSettings['labelPosition'],
              })
            }
          />
        </Row>
        <Row label="Label background">
          <Toggle
            label="Position label background"
            checked={s.labelBackground}
            onChange={(labelBackground) => config({ labelBackground })}
          />
          <NumberField
            label="Position label opacity"
            value={s.labelOpacity * 100}
            min={0}
            max={100}
            onChange={(labelOpacity) => config({ labelOpacity: labelOpacity / 100 })}
          />
        </Row>
        <Row label="Border / corner radius">
          <Toggle
            label="Position label border"
            checked={s.labelBorder}
            onChange={(labelBorder) => config({ labelBorder })}
          />
          <NumberField
            label="Position label radius"
            value={s.labelRadius}
            min={0}
            max={16}
            onChange={(labelRadius) => config({ labelRadius })}
          />
        </Row>
        <Row label="Padding (px)">
          <NumberField
            label="Position label padding"
            value={s.labelPadding}
            min={0}
            max={20}
            onChange={(labelPadding) => config({ labelPadding })}
          />
        </Row>
        <Row label="Offsets X / Y (px)">
          <NumberField
            label="Position label horizontal offset"
            value={s.labelOffsetX}
            min={-500}
            max={500}
            onChange={(labelOffsetX) => config({ labelOffsetX })}
          />
          <NumberField
            label="Position label vertical offset"
            value={s.labelOffsetY}
            min={-500}
            max={500}
            onChange={(labelOffsetY) => config({ labelOffsetY })}
          />
        </Row>
        {(
          [
            ['Target label', 'targetLabel'],
            ['Stop label', 'stopLabel'],
            ['Entry label', 'entryLabel'],
          ] as const
        ).map(([label, key]) => (
          <Row
            key={key}
            label={label}
          >
            <ControlInput
              aria-label={text(label)}
              value={s[key]}
              onChange={(e) => config({ [key]: e.target.value })}
              className={cn(input, 'w-40')}
            />
          </Row>
        ))}
      </Section>
    </>
  );
}
