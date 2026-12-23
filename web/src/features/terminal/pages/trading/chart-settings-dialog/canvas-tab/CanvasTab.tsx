import { type ChartPreferences } from '../../../../hooks/useChartPreferences.ts';
import { type ChartColors } from '../../constants.ts';
import { useUpdateChartPreferences } from '../context.ts';
import {
  ColorRow,
  ColorSwatch,
  Section,
  ToggleRow,
} from '../fields/ChartSettingsFields.tsx';
export function CanvasTab({
  prefs: p,
  theme,
}: {
  prefs: ChartPreferences;
  theme: ChartColors;
}) {
  const set = useUpdateChartPreferences();

  return (
    <>
      <Section
        title="Background & scales"
        guide="background"
      >
        <ColorRow
          label="Background color"
          pref="colorBackground"
          value={p.colorBackground}
          fallback={theme.background}
        />
        <ColorRow
          label="Scale text color"
          pref="colorScaleText"
          value={p.colorScaleText}
          fallback={theme.text}
        />
      </Section>
      <Section
        title="Chart elements"
        guide="elements"
      >
        <ToggleRow
          label="Grid"
          checked={p.showGrid}
          onChange={(v) => set({ showGrid: v })}
        >
          <ColorSwatch
            label="Grid color"
            pref="colorGrid"
            value={p.colorGrid}
            fallback={theme.grid}
          />
        </ToggleRow>
        <ToggleRow
          label="Show volume"
          hint="Histogram beneath the price chart"
          checked={p.showVolume}
          onChange={(v) => set({ showVolume: v })}
        />
        <ToggleRow
          label="Symbol watermark"
          checked={p.showWatermark}
          onChange={(v) => set({ showWatermark: v })}
        />
      </Section>
      <Section
        title="Chart information"
        guide="info"
      >
        <ToggleRow
          label="Symbol and timeframe"
          checked={p.showSymbolTimeframe}
          onChange={(v) => set({ showSymbolTimeframe: v })}
        />
        <ToggleRow
          label="OHLC legend"
          checked={p.showOhlcLegend}
          onChange={(v) => set({ showOhlcLegend: v })}
        />
        <ToggleRow
          label="Bid / Ask / Spread"
          checked={p.showBidAskSpread}
          onChange={(v) => set({ showBidAskSpread: v })}
        />
      </Section>
    </>
  );
}
