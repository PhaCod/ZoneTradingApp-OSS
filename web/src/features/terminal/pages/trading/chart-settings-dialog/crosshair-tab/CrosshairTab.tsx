import { type ChartPreferences } from '../../../../hooks/useChartPreferences.ts';
import { type ChartColors } from '../../constants.ts';
import { useUpdateChartPreferences } from '../context.ts';
import {
  ColorRow,
  ColorSwatch,
  NumberSetting,
  Section,
  ToggleRow,
} from '../fields/ChartSettingsFields.tsx';
export function CrosshairTab({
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
        title="Pointer"
        guide="pointer"
      >
        <ColorRow
          label="Cursor color"
          pref="colorCrosshairCursor"
          value={p.colorCrosshairCursor}
          fallback={p.colorCrosshair || theme.crosshair}
        />
      </Section>
      <Section
        title="Cursor guides"
        guide="guides"
      >
        <ColorRow
          label="Default crosshair color"
          pref="colorCrosshair"
          value={p.colorCrosshair}
          fallback={theme.crosshair}
        />
        <ToggleRow
          label="Vertical line"
          checked={p.showCrosshairVertical}
          onChange={(v) => set({ showCrosshairVertical: v })}
        >
          <ColorSwatch
            label="Vertical crosshair color"
            pref="colorCrosshairVertical"
            value={p.colorCrosshairVertical}
            fallback={p.colorCrosshair || theme.crosshair}
          />
        </ToggleRow>
        <ToggleRow
          label="Horizontal line"
          checked={p.showCrosshairHorizontal}
          onChange={(v) => set({ showCrosshairHorizontal: v })}
        >
          <ColorSwatch
            label="Horizontal crosshair color"
            pref="colorCrosshairHorizontal"
            value={p.colorCrosshairHorizontal}
            fallback={p.colorCrosshair || theme.crosshair}
          />
        </ToggleRow>
      </Section>
      <Section
        title="Time label"
        guide="time-label"
      >
        <ColorRow
          label="Time label background"
          pref="colorCrosshairTimeLabelBg"
          value={p.colorCrosshairTimeLabelBg}
          fallback="#363a45"
        />
        <ColorRow
          label="Time label text"
          pref="colorCrosshairTimeLabelText"
          value={p.colorCrosshairTimeLabelText}
          fallback="#ffffff"
        />
        <NumberSetting
          label="Time label text size"
          value={p.crosshairTimeLabelFontSize}
          min={8}
          max={24}
          onChange={(value) => set({ crosshairTimeLabelFontSize: value })}
        />
        <NumberSetting
          label="Bottom margin"
          value={p.crosshairTimeLabelMarginBottom}
          min={0}
          max={40}
          onChange={(value) => set({ crosshairTimeLabelMarginBottom: value })}
        />
      </Section>
    </>
  );
}
