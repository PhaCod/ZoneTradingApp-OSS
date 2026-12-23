import { CandlestickChart, LineChart } from 'lucide-react';
import { BubbleChartSettings } from '../../../../../market-studies/components/bubble-chart-settings/BubbleChartSettings.tsx';
import { FootprintChartSettings } from '../../footprint-chart-settings/FootprintChartSettings.tsx';
import { ControlButton } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { type ChartPreferences } from '../../../../hooks/useChartPreferences.ts';
import { cn } from '../../../../lib/utils.ts';
import { normalizeChartLineWidth } from '../../chartTypes.ts';
import { type ChartColors } from '../../constants.ts';
import { useUpdateChartPreferences } from '../context.ts';
import {
  ColorRow,
  ColorSwatch,
  Row,
  Section,
  ToggleRow,
} from '../fields/ChartSettingsFields.tsx';
import { TerminalText } from '../../../../i18n/TerminalText.tsx';
export function ChartTab({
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
        title="Candles"
        guide="candles"
        icon={CandlestickChart}
      >
        <Row label="Body colors">
          <span className="text-[10px] text-muted-foreground">
            <TerminalText label={'Up'} />
          </span>
          <ColorSwatch
            label="Up candle body"
            pref="candleUpColor"
            value={p.candleUpColor}
            fallback={p.colorBackground || theme.bodyUp}
          />
          <span className="ml-1 text-[10px] text-muted-foreground">
            <TerminalText label={'Down'} />
          </span>
          <ColorSwatch
            label="Down candle body"
            pref="candleDownColor"
            value={p.candleDownColor}
            fallback={p.colorBackground || theme.bodyDown}
          />
        </Row>
        <ToggleRow
          label="Wicks"
          checked={p.showWicks}
          onChange={(v) => set({ showWicks: v })}
        />
        <Row label="Wick colors">
          <span className="text-[10px] text-muted-foreground">
            <TerminalText label={'Up'} />
          </span>
          <ColorSwatch
            label="Up candle wick"
            pref="candleUpWickColor"
            value={p.candleUpWickColor}
            fallback={p.candleUpBorderColor || p.accentColor || theme.borderUp}
          />
          <span className="text-[10px] text-muted-foreground">
            <TerminalText label={'Down'} />
          </span>
          <ColorSwatch
            label="Down candle wick"
            pref="candleDownWickColor"
            value={p.candleDownWickColor}
            fallback={p.candleDownBorderColor || theme.borderDown}
          />
        </Row>
        <ToggleRow
          label="Borders"
          checked={p.showCandleBorders}
          onChange={(v) => set({ showCandleBorders: v })}
        />
        <Row label="Border colors">
          <span className="text-[10px] text-muted-foreground">
            <TerminalText label={'Up'} />
          </span>
          <ColorSwatch
            label="Up candle border"
            pref="candleUpBorderColor"
            value={p.candleUpBorderColor}
            fallback={p.accentColor || theme.borderUp}
          />
          <span className="ml-1 text-[10px] text-muted-foreground">
            <TerminalText label={'Down'} />
          </span>
          <ColorSwatch
            label="Down candle border"
            pref="candleDownBorderColor"
            value={p.candleDownBorderColor}
            fallback={theme.borderDown}
          />
        </Row>
      </Section>
      <Section
        title="Line chart"
        guide="line"
        icon={LineChart}
      >
        <ColorRow
          label="Line chart color"
          pref="colorChartLine"
          value={p.colorChartLine}
          fallback={p.candleUpColor || p.accentColor || theme.up}
        />
        <Row label="Line width">
          <div
            role="radiogroup"
            aria-label="Line width"
            className="chart-settings-dialog__segments"
          >
            {([1, 2, 3, 4] as const).map((width) => (
              <ControlButton
                key={width}
                type="button"
                role="radio"
                aria-label={`${width} px`}
                aria-checked={normalizeChartLineWidth(p.chartLineWidth) === width}
                onClick={() => set({ chartLineWidth: String(width) })}
                className={cn(
                  'chart-settings-dialog__segment',
                  normalizeChartLineWidth(p.chartLineWidth) === width
                    ? 'bg-secondary text-foreground'
                    : 'text-muted-foreground hover:bg-secondary/60',
                )}
              >
                <span
                  aria-hidden="true"
                  className="w-3 rounded-sm bg-current"
                  style={{ height: width }}
                />
                {width}
              </ControlButton>
            ))}
          </div>
        </Row>
      </Section>
      <div className="chart-settings-dialog__embedded-number-controls">
        <BubbleChartSettings
          value={p.bubbleSettings}
          onChange={(bubbleSettings) => set({ bubbleSettings })}
        />
        <FootprintChartSettings
          value={p.footprintSettings}
          onChange={(footprintSettings) => set({ footprintSettings })}
        />
      </div>
    </>
  );
}
