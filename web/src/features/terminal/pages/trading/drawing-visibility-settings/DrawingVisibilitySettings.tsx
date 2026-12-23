import {
  drawingTimeframes,
  drawingVisibilityPatch,
} from '../../../lib/chart-plugins/drawing-tools/drawingVisibility.ts';
import { TIMEFRAMES, type DrawingLine } from '../constants.ts';
import {
  DrawingSettingsRow as Row,
  DrawingSettingsSection as Section,
  DrawingToggle as Toggle,
} from '../drawing-settings-controls/DrawingSettingsControls.tsx';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

export function DrawingVisibilitySettings({
  drawing,
  currentTf,
  onChange,
}: {
  drawing: DrawingLine;
  currentTf: string;
  onChange: (patch: Partial<DrawingLine>) => void;
}) {
  const selected = drawingTimeframes(drawing);
  const all = selected === undefined;
  const toggle = (timeframe: string, checked: boolean) => {
    const current = selected ?? [...TIMEFRAMES];
    onChange(
      drawingVisibilityPatch(
        drawing,
        checked
          ? [...new Set([...current, timeframe])]
          : current.filter((tf) => tf !== timeframe),
      ),
    );
  };

  return (
    <>
      <Section title="Drawing visibility">
        <Row label="Show drawing">
          <Toggle
            label="Show drawing"
            checked={!drawing.hidden}
            onChange={(visible) => onChange({ hidden: !visible })}
          />
        </Row>
        <Row label="All timeframes">
          <Toggle
            label="All timeframes"
            checked={all}
            onChange={(checked) =>
              onChange(drawingVisibilityPatch(drawing, checked ? undefined : [currentTf]))
            }
          />
        </Row>
      </Section>
      <div className="grid grid-cols-3 gap-x-4 gap-y-2 sm:grid-cols-6">
        {TIMEFRAMES.map((tf) => (
          <Toggle
            key={tf}
            label={tf}
            checked={all || selected.includes(tf)}
            onChange={(checked) => toggle(tf, checked)}
          />
        ))}
      </div>
      <p className="mt-4 text-[11px] leading-4 text-muted-foreground">
        <TerminalText
          label={
            'Choose exactly where this drawing appears. No selected timeframes hides it everywhere until you enable one again.'
          }
        />
      </p>
    </>
  );
}
