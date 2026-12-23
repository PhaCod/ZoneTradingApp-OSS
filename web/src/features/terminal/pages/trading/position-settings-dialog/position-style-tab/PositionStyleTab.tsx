import {
  drawingProjection,
  drawingProjectionPatch,
} from '../../../../lib/chart-plugins/drawing-tools/drawingProjection.ts';
import type { PositionSettings } from '../../../../lib/chart-plugins/drawing-tools/positionSettings.ts';
import type { DrawingLine } from '../../constants.ts';
import { NumberField } from '../number-field/NumberField.tsx';
import { Color } from '../color/Color.tsx';
import { Toggle } from '../toggle/Toggle.tsx';
import { Row } from '../row/Row.tsx';
import { Section } from '../section/Section.tsx';
import { Select } from '../select/Select.tsx';
import { StrokeSection } from '../stroke-section/StrokeSection.tsx';
import { lineStyles } from '../styles.ts';
import type { Props } from './types.ts';

export function PositionStyleTab({ profit, patch, loss, s, config, drawing }: Props) {
  return (
    <>
      <Section title="Reward & risk zones">
        <Row label="Target / stop colors">
          <Color
            label="Position profit color"
            value={profit}
            onChange={(profitColor) => patch({ profitColor })}
          />
          <Color
            label="Position loss color"
            value={loss}
            onChange={(lossColor) => patch({ lossColor })}
          />
        </Row>
        <Row label="Zone background">
          <Toggle
            label="Show position fills"
            checked={s.showFills}
            onChange={(showFills) => config({ showFills })}
          />
          <Select
            label="Position fill style"
            value={s.fillStyle}
            options={['solid', 'gradient']}
            onChange={(fillStyle) =>
              config({
                fillStyle: fillStyle as PositionSettings['fillStyle'],
              })
            }
          />
        </Row>
        <Row label="Target opacity (%)">
          <NumberField
            label="Position profit opacity"
            value={s.profitOpacity * 100}
            min={0}
            max={100}
            onChange={(profitOpacity) => config({ profitOpacity: profitOpacity / 100 })}
          />
        </Row>
        <Row label="Stop opacity (%)">
          <NumberField
            label="Position loss opacity"
            value={s.lossOpacity * 100}
            min={0}
            max={100}
            onChange={(lossOpacity) => config({ lossOpacity: lossOpacity / 100 })}
          />
        </Row>
        <Row label="Side borders">
          <Toggle
            label="Show position borders"
            checked={s.showBorders}
            onChange={(showBorders) => config({ showBorders })}
          />
          <NumberField
            label="Position border opacity"
            value={s.borderOpacity * 100}
            min={0}
            max={100}
            onChange={(borderOpacity) => config({ borderOpacity: borderOpacity / 100 })}
          />
        </Row>
      </Section>
      <Section title="Entry line">
        <Row label="Color / width">
          <Color
            label="Position entry color"
            value={drawing.color}
            onChange={(color) => patch({ color })}
          />
          <NumberField
            label="Position entry width"
            value={drawing.width ?? 1}
            min={0.1}
            max={10}
            onChange={(width) => patch({ width })}
          />
        </Row>
        <Row label="Pattern / opacity (%)">
          <Select
            label="Position entry style"
            value={drawing.lineStyle ?? 'dashed'}
            options={lineStyles}
            onChange={(lineStyle) =>
              patch({
                lineStyle: lineStyle as DrawingLine['lineStyle'],
              })
            }
          />
          <NumberField
            label="Position entry opacity"
            value={(drawing.opacity ?? 1) * 100}
            min={0}
            max={100}
            onChange={(opacity) => patch({ opacity: opacity / 100 })}
          />
        </Row>
      </Section>
      <StrokeSection
        title="Target line"
        value={s.targetLine}
        onChange={(targetLine) => config({ targetLine })}
      />
      <StrokeSection
        title="Stop line"
        value={s.stopLine}
        onChange={(stopLine) => config({ stopLine })}
      />
      <Section title="Extent & progress">
        <Row
          label="Follow current candle"
          hint="Move the right endpoint with the latest candle and the configured bar offset."
        >
          <Toggle
            label="Extend from current bar"
            checked={drawingProjection(drawing).enabled}
            onChange={(enabled) => patch(drawingProjectionPatch(drawing, enabled))}
          />
        </Row>
        {drawingProjection(drawing).enabled && (
          <Row label="Bars beyond current candle">
            <NumberField
              label="Position projection bars"
              value={drawingProjection(drawing).bars}
              min={0}
              max={5000}
              step={1}
              onChange={(bars) => patch(drawingProjectionPatch(drawing, true, bars))}
            />
          </Row>
        )}
        <Row label="Extend level lines">
          <Toggle
            label="Extend position left"
            checked={s.extendLeft}
            onChange={(extendLeft) => config({ extendLeft })}
          />
          <Toggle
            label="Extend position right"
            checked={s.extendRight}
            onChange={(extendRight) =>
              patch({
                positionSettings: { ...s, extendRight },
                ...(extendRight ? { extendFromCurrent: false } : {}),
              })
            }
          />
        </Row>
        <Row label="Price progress line">
          <Toggle
            label="Show position progress line"
            checked={drawing.showPositionPriceLine !== false}
            onChange={(showPositionPriceLine) => patch({ showPositionPriceLine })}
          />
          <Color
            label="Position progress color"
            value={drawing.positionPriceLineColor ?? '#94a3b8'}
            onChange={(positionPriceLineColor) => patch({ positionPriceLineColor })}
          />
        </Row>
        <Row label="Progress style / width">
          <Select
            label="Position progress style"
            value={drawing.positionPriceLineStyle ?? 'dashed'}
            options={lineStyles}
            onChange={(positionPriceLineStyle) =>
              patch({
                positionPriceLineStyle:
                  positionPriceLineStyle as DrawingLine['positionPriceLineStyle'],
              })
            }
          />
          <NumberField
            label="Position progress width"
            value={s.progressWidth}
            min={0.1}
            max={10}
            onChange={(progressWidth) => config({ progressWidth })}
          />
        </Row>
        <Row label="Progress opacity (%)">
          <NumberField
            label="Position progress opacity"
            value={s.progressOpacity * 100}
            min={0}
            max={100}
            onChange={(progressOpacity) =>
              config({ progressOpacity: progressOpacity / 100 })
            }
          />
        </Row>
        <Row label="Highlight filled price movement">
          <Toggle
            label="Show progress shading"
            checked={s.showProgressFill}
            onChange={(showProgressFill) => config({ showProgressFill })}
          />
        </Row>
      </Section>
    </>
  );
}
