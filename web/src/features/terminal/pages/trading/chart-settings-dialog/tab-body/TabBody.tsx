import { Clock3 } from 'lucide-react';
import { ChartTimeZoneSelect } from '../../chart-time-zone-select/ChartTimeZoneSelect.tsx';
import { resolveChartTimeZone } from '../../chartTimeZone.ts';
import { CHART_COLORS } from '../../constants.ts';
import { CanvasTab } from '../canvas-tab/CanvasTab.tsx';
import { ChartTab } from '../chart-tab/ChartTab.tsx';
import { useUpdateChartPreferences } from '../context.ts';
import { CrosshairTab } from '../crosshair-tab/CrosshairTab.tsx';
import { DesignTab } from '../design-tab/DesignTab.tsx';
import { DrawingsTab } from '../drawings-tab/DrawingsTab.tsx';
import { EventsTab } from '../events-tab/EventsTab.tsx';
import { Row, Section, ToggleRow } from '../fields/ChartSettingsFields.tsx';
import { PriceTab } from '../price-tab/PriceTab.tsx';
import { ShortcutsTab } from '../shortcuts-tab/ShortcutsTab.tsx';
import type { TabId } from '../settings.ts';
import { TradingTab } from '../trading-tab/TradingTab.tsx';
import { TimeframesTab } from '../timeframes-tab/TimeframesTab.tsx';
import type { ChartSettingsDialogProps } from '../types.ts';
import { TerminalText } from '../../../../i18n/TerminalText.tsx';
export function TabBody({ tab, props }: { tab: TabId; props: ChartSettingsDialogProps }) {
  const update = useUpdateChartPreferences();
  const theme = props.isDark ? CHART_COLORS.dark : CHART_COLORS.light;
  if (tab === 'design') {
    return <DesignTab />;
  }
  if (tab === 'shortcuts') {
    return <ShortcutsTab />;
  }
  if (tab === 'timeframes') {
    return <TimeframesTab value={props.prefs.toolbarTimeframes} />;
  }
  if (tab === 'chart') {
    return (
      <ChartTab
        prefs={props.prefs}
        theme={theme}
      />
    );
  }
  if (tab === 'canvas') {
    return (
      <CanvasTab
        prefs={props.prefs}
        theme={theme}
      />
    );
  }
  if (tab === 'price') {
    return (
      <PriceTab
        prefs={props.prefs}
        theme={theme}
        symbol={props.symbol}
        symbolPrice={props.symbolPrice}
        priceDigits={props.priceDigits}
      />
    );
  }
  if (tab === 'crosshair') {
    return (
      <CrosshairTab
        prefs={props.prefs}
        theme={theme}
      />
    );
  }
  if (tab === 'trading') {
    return (
      <TradingTab
        prefs={props.prefs}
        theme={theme}
        hasAccount={props.hasAccount}
        challengeInstanceId={props.challengeInstanceId}
        challengeBalance={props.challengeBalance}
      />
    );
  }
  if (tab === 'drawings') {
    return <DrawingsTab prefs={props.prefs} />;
  }
  if (tab === 'time') {
    return (
      <>
        <Section
          title="Chart time"
          guide="chart-time"
          icon={Clock3}
        >
          <Row label="Time zone">
            <ChartTimeZoneSelect
              value={props.prefs.timeZone}
              exchangeZone={props.exchangeTimeZone}
              onChange={(timeZone) => update({ timeZone })}
            />
          </Row>
          <p className="mt-3 text-[11px] leading-5 text-muted-foreground">
            <TerminalText
              label={
                'City time zones follow daylight saving at the date of each candle. Fixed UTC offsets stay constant. Chart and crosshair labels update immediately in realtime and replay.'
              }
            />
          </p>
          <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
            <TerminalText label={'Exchange time:'} />{' '}
            {resolveChartTimeZone('exchange', props.exchangeTimeZone)}
            {!props.exchangeTimeZone &&
              ' (UTC fallback; the data source has not provided an exchange time zone).'}
          </p>
        </Section>
        <Section
          title="Time scale"
          guide="time-scale"
          icon={Clock3}
        >
          <ToggleRow
            label="Extend time to the right"
            hint="Show future time beyond the latest candle, like TradingView."
            checked={props.prefs.extendTimeScale}
            onChange={(extendTimeScale) => update({ extendTimeScale })}
          />
        </Section>
      </>
    );
  }

  return <EventsTab {...props} />;
}
