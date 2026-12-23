import { CHART_LAYOUTS, type ChartLayout } from '../chartLayouts.ts';
import './chart-layout-glyph.css';

export function ChartLayoutGlyph({ layout }: { layout: ChartLayout }) {
  const option = CHART_LAYOUTS.find((item) => item.id === layout) ?? CHART_LAYOUTS[0]!;
  const areas = new Set(option.areas.replaceAll('"', '').replaceAll(/\s/g, '').split(''));

  return (
    <span
      aria-hidden="true"
      className="chart-layout-glyph"
      style={{
        gridTemplateAreas: option.areas,
        gridTemplateColumns: option.columns,
        gridTemplateRows: option.rows,
      }}
    >
      {[...areas].map((area) => (
        <span
          key={area}
          style={{ gridArea: area }}
        />
      ))}
    </span>
  );
}
