import { ToolbarPlacement } from './toolbar-placement/ToolbarPlacement.tsx';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { useState } from 'react';
import { type ChartPreferences } from '../../../../hooks/useChartPreferences.ts';
import type { DrawingLine } from '../../constants.ts';
import { getStyleDefaults, setTypeDefault } from '../../drawingStyles.ts';
import { useUpdateChartPreferences } from '../context.ts';
import {
  MeasureColorSwatch,
  Row,
  Section,
  ToggleRow,
} from '../fields/ChartSettingsFields.tsx';
export function DrawingsTab({ prefs: p }: { prefs: ChartPreferences }) {
  const set = useUpdateChartPreferences();
  const text = useTerminalText();
  const savedMeasure = getStyleDefaults().measure as Partial<DrawingLine> | undefined;
  const [measure, setMeasure] = useState(
    savedMeasure?.measureSettings ?? {
      lineColor: '#b2b5be',
      showBackground: true,
      backgroundColor: '#b2b5be',
      backgroundOpacity: 0.12,
      showHorizontal: true,
      showVertical: true,
      showArrows: true,
      arrowColor: '#2196F3',
    },
  );
  const updateMeasure = (patch: Partial<NonNullable<DrawingLine['measureSettings']>>) => {
    const next = { ...measure, ...patch };
    setMeasure(next);
    setTypeDefault('measure', {
      id: 'measure-default',
      type: 'trendline',
      price: 0,
      color: '#2196F3',
      width: 1,
      measure: true,
      measureSettings: next,
    });
  };

  return (
    <>
      <Section
        title={text('Drawing toolbar')}
        guide="toolbar"
      >
        <ToggleRow
          label={text('Dock to chart')}
          hint={text(
            'Keep tools attached to the chart edge, or switch off to drag freely.',
          )}
          checked={p.drawingToolbarStick}
          onChange={(value) => set({ drawingToolbarStick: value })}
        />
        <ToolbarPlacement prefs={p} />
        <ToggleRow
          label={text('Group tools into dropdowns')}
          hint={text(
            p.drawingToolbarStick
              ? 'Show tool categories. Expanded tools regroup automatically when space is limited.'
              : 'Floating toolbar shows starred favorites and keeps every other tool in one menu.',
          )}
          disabled={!p.drawingToolbarStick}
          checked={p.drawingToolbarGrouped}
          onChange={(value) => set({ drawingToolbarGrouped: value })}
        />
      </Section>
      <Section
        title="Measure defaults"
        guide="measure"
      >
        <Row label="Line color">
          <MeasureColorSwatch
            label="Measure line color"
            value={measure.lineColor ?? '#b2b5be'}
            onChange={(value) => updateMeasure({ lineColor: value })}
          />
        </Row>
        <ToggleRow
          label="Background"
          checked={measure.showBackground !== false}
          onChange={(v) => updateMeasure({ showBackground: v })}
        />
        <ToggleRow
          label="Horizontal guide"
          checked={measure.showHorizontal !== false}
          onChange={(v) => updateMeasure({ showHorizontal: v })}
        />
        <ToggleRow
          label="Vertical guide"
          checked={measure.showVertical !== false}
          onChange={(v) => updateMeasure({ showVertical: v })}
        />
        <ToggleRow
          label="Arrows"
          checked={measure.showArrows !== false}
          onChange={(v) => updateMeasure({ showArrows: v })}
        />
        <Row label="Background color">
          <MeasureColorSwatch
            label="Measure background color"
            value={measure.backgroundColor ?? '#b2b5be'}
            onChange={(value) => updateMeasure({ backgroundColor: value })}
          />
        </Row>
        <Row label="Arrow color">
          <MeasureColorSwatch
            label="Measure arrow color"
            value={measure.arrowColor ?? '#2196F3'}
            onChange={(value) => updateMeasure({ arrowColor: value })}
          />
        </Row>
      </Section>
    </>
  );
}
