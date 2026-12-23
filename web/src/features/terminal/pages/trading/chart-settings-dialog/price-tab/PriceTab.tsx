import { type ChartPreferences } from '../../../../hooks/useChartPreferences.ts';
import { type ChartColors } from '../../constants.ts';
import { ReplayDropdown } from '../../replay-dropdown/ReplayDropdown.tsx';
import { SymbolPriceOffsetSetting } from '../../symbol-price-offset-setting/SymbolPriceOffsetSetting.tsx';
import { useUpdateChartPreferences } from '../context.ts';
import { QuoteLineSettings } from '../quote-line-settings/QuoteLineSettings.tsx';
import { ProfileSyncStatus } from '../../../../../chart-style/components/profile-sync-status/ProfileSyncStatus.tsx';
import {
  ColorRow,
  NumberSetting,
  Row,
  Section,
  ToggleRow,
} from '../fields/ChartSettingsFields.tsx';
import { TerminalText } from '../../../../i18n/TerminalText.tsx';
export function PriceTab({
  prefs: p,
  theme,
  symbol,
  symbolPrice,
  priceDigits,
}: {
  prefs: ChartPreferences;
  theme: ChartColors;
  symbol?: string;
  symbolPrice?: number;
  priceDigits?: number;
}) {
  const set = useUpdateChartPreferences();

  return (
    <>
      <ProfileSyncStatus />
      {symbol && (
        <Section
          title="Symbol price adjustment"
          guide="offset"
        >
          <div className="chart-settings-dialog__embedded-number-controls">
            <SymbolPriceOffsetSetting
              key={symbol}
              symbol={symbol}
              price={symbolPrice}
              digits={priceDigits}
            />
          </div>
        </Section>
      )}
      <Section
        title="Current price"
        guide="current"
      >
        <p className="py-2 text-[11px] leading-4 text-muted-foreground">
          <TerminalText
            label={
              "Live charts follow the broker's Bid quote. Replay follows the visible candle close. Symbol price adjustments apply to both."
            }
          />
        </p>
        <Row
          label="Price scale decimals"
          hint="Auto uses the symbol's default precision."
        >
          <ReplayDropdown
            showChevron
            label="Price scale decimals"
            value={p.priceScaleDecimals}
            options={[
              { value: 'auto', label: 'Auto' },
              ...Array.from({ length: 9 }, (_, decimals) => ({
                value: String(decimals),
                label: `${decimals} ${decimals === 1 ? 'decimal' : 'decimals'}`,
              })),
            ]}
            onChange={(value) => set({ priceScaleDecimals: value })}
            className="w-28"
            restoreFocus
          />
        </Row>
        <ColorRow
          label="Current price line color"
          pref="colorCurrentPriceLine"
          value={p.colorCurrentPriceLine}
          fallback={p.accentColor || theme.lastPriceUp}
        />
        <NumberSetting
          label="Current price line width"
          value={p.currentPriceLineWidth}
          min={1}
          max={4}
          onChange={(value) => set({ currentPriceLineWidth: value })}
        />
        <Row label="Current price line style">
          <ReplayDropdown
            showChevron
            label="Current price line style"
            value={p.currentPriceLineStyle}
            options={['solid', 'dashed', 'dotted'].map((value) => ({
              value,
              label: value[0]!.toUpperCase() + value.slice(1),
            }))}
            onChange={(value) => set({ currentPriceLineStyle: value })}
            className="w-28"
            restoreFocus
          />
        </Row>
        <ColorRow
          label="Price label background"
          pref="colorCurrentPriceBg"
          value={p.colorCurrentPriceBg}
          fallback={p.accentColor || theme.lastPriceUp}
        />
        <ColorRow
          label="Price label text"
          pref="colorCurrentPriceText"
          value={p.colorCurrentPriceText}
          fallback="#ffffff"
        />
        <ColorRow
          label="Countdown text color"
          pref="colorCurrentPriceCountdown"
          value={p.colorCurrentPriceCountdown}
          fallback={p.colorCurrentPriceText || '#ffffff'}
        />
        <NumberSetting
          label="Price label text size"
          value={p.currentPriceLabelFontSize}
          min={8}
          max={24}
          onChange={(value) => set({ currentPriceLabelFontSize: value })}
        />
        <NumberSetting
          label="Countdown text size"
          value={
            p.currentPriceCountdownFontSize ||
            String(Math.max(8, (Number(p.currentPriceLabelFontSize) || 11) - 1))
          }
          min={8}
          max={24}
          onChange={(value) => set({ currentPriceCountdownFontSize: value })}
        />
        <NumberSetting
          label="Countdown top padding"
          value={p.currentPriceCountdownPaddingTop}
          min={0}
          max={12}
          step={0.5}
          onChange={(value) => set({ currentPriceCountdownPaddingTop: value })}
        />
        <NumberSetting
          label="Price label width"
          value={p.currentPriceLabelWidth}
          min={64}
          max={240}
          onChange={(value) => set({ currentPriceLabelWidth: value })}
        />
        <NumberSetting
          label="Right margin"
          value={p.currentPriceLabelMarginRight}
          min={0}
          max={40}
          onChange={(value) => set({ currentPriceLabelMarginRight: value })}
        />
        <NumberSetting
          label="Price / countdown gap"
          value={p.currentPriceLabelGap}
          min={0}
          max={24}
          onChange={(value) => set({ currentPriceLabelGap: value })}
        />
        <NumberSetting
          label="Left padding"
          value={p.currentPriceLabelPaddingLeft}
          min={0}
          max={24}
          onChange={(value) => set({ currentPriceLabelPaddingLeft: value })}
        />
        <NumberSetting
          label="Right padding"
          value={p.currentPriceLabelPaddingRight}
          min={0}
          max={24}
          onChange={(value) => set({ currentPriceLabelPaddingRight: value })}
        />
        <NumberSetting
          label="Vertical padding"
          value={p.currentPriceLabelPaddingY}
          min={0}
          max={12}
          onChange={(value) => set({ currentPriceLabelPaddingY: value })}
        />
        <Row label="Countdown position">
          <ReplayDropdown
            showChevron
            label="Countdown position"
            value={p.currentPriceCountdownPosition}
            options={[
              { value: 'right', label: 'Right' },
              { value: 'left', label: 'Left' },
              { value: 'top', label: 'Top' },
              { value: 'bottom', label: 'Bottom' },
            ]}
            onChange={(value) =>
              set({
                currentPriceCountdownPosition:
                  value as ChartPreferences['currentPriceCountdownPosition'],
              })
            }
            className="w-28"
            restoreFocus
          />
        </Row>
        <ToggleRow
          label="Candle countdown"
          checked={p.showCountdown}
          onChange={(v) => set({ showCountdown: v })}
        />
      </Section>
      <QuoteLineSettings
        side="bid"
        prefs={p}
        theme={theme}
      />
      <QuoteLineSettings
        side="ask"
        prefs={p}
        theme={theme}
      />
    </>
  );
}
