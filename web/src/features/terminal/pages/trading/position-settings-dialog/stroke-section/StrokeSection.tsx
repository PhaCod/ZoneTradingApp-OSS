import type { PositionStroke } from '../../../../lib/chart-plugins/drawing-tools/positionSettings.ts';
import { NumberField } from '../number-field/NumberField.tsx';
import { Color } from '../color/Color.tsx';
import { Toggle } from '../toggle/Toggle.tsx';
import { Row } from '../row/Row.tsx';
import { Section } from '../section/Section.tsx';
import { Select } from '../select/Select.tsx';
import { lineStyles } from '../styles.ts';

export function StrokeSection({
  title,
  value,
  onChange,
}: {
  title: string;
  value: PositionStroke;
  onChange: (s: PositionStroke) => void;
}) {
  const patch = (p: Partial<PositionStroke>) => onChange({ ...value, ...p });

  return (
    <Section title={title}>
      <Row label="Visibility / color">
        <Toggle
          label={`Show ${title.toLowerCase()}`}
          checked={value.visible}
          onChange={(visible) => patch({ visible })}
        />
        <Color
          label={`${title} color`}
          value={value.color}
          onChange={(color) => patch({ color })}
        />
      </Row>
      <Row label="Width / pattern">
        <NumberField
          label={`${title} width`}
          value={value.width}
          min={0.1}
          max={10}
          onChange={(width) => patch({ width })}
        />
        <Select
          label={`${title} style`}
          value={value.style}
          options={lineStyles}
          onChange={(style) => patch({ style: style as PositionStroke['style'] })}
        />
      </Row>
      <Row label="Opacity (%)">
        <NumberField
          label={`${title} opacity`}
          value={value.opacity * 100}
          min={0}
          max={100}
          onChange={(opacity) => patch({ opacity: opacity / 100 })}
        />
      </Row>
    </Section>
  );
}
