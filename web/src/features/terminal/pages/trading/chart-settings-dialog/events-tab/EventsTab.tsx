import { CalendarDays } from 'lucide-react';
import { ControlButton } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { ReplayDropdown } from '../../replay-dropdown/ReplayDropdown.tsx';
import { useUpdateChartPreferences } from '../context.ts';
import { ColorSwatch, Row, Section, ToggleRow } from '../fields/ChartSettingsFields.tsx';
import type { ChartSettingsDialogProps } from '../types.ts';
import { TerminalText } from '../../../../i18n/TerminalText.tsx';
export function EventsTab({
  prefs,
  isDark,
  activePlugins,
  onTogglePlugin,
  onOpenNewsConfig,
  onClose,
}: ChartSettingsDialogProps) {
  const update = useUpdateChartPreferences();

  return (
    <>
      <Section
        title="Sessions"
        guide="sessions"
      >
        <ToggleRow
          label="Session breaks"
          hint="Separate consecutive trading days on intraday charts"
          checked={activePlugins.includes('session-breaks')}
          disabled={!onTogglePlugin}
          onChange={() => onTogglePlugin?.('session-breaks')}
        >
          <ColorSwatch
            label="Session break color"
            pref="colorSessionBreaks"
            value={prefs.colorSessionBreaks}
            fallback={isDark ? '#6b7280' : '#b2b5be'}
          />
        </ToggleRow>
        <Row label="Session break width">
          <ReplayDropdown
            showChevron
            label="Session break width"
            value={prefs.sessionBreakWidth}
            options={[0.1, 0.25, 0.5, 1, 2, 3, 4].map((width) => ({
              value: String(width),
              label: `${width} px`,
            }))}
            onChange={(sessionBreakWidth) => update({ sessionBreakWidth })}
            className="w-20"
          />
        </Row>
        <Row label="Session break style">
          <ReplayDropdown
            showChevron
            label="Session break style"
            value={prefs.sessionBreakStyle}
            options={[
              { value: 'solid', label: 'Solid ───' },
              { value: 'dashed', label: 'Dash ┄┄┄' },
              { value: 'dotted', label: 'Dot ···' },
              { value: 'dash-dot', label: 'Dash dot ┄·┄' },
            ]}
            onChange={(sessionBreakStyle) => update({ sessionBreakStyle })}
            className="w-28"
          />
        </Row>
        <ToggleRow
          label="Session highlighting"
          hint="Shade Asia, London and New York sessions"
          checked={activePlugins.includes('session')}
          disabled={!onTogglePlugin}
          onChange={() => onTogglePlugin?.('session')}
        />
      </Section>
      <Section
        title="Economic events"
        guide="news"
      >
        <p className="mb-3 text-[11px] leading-5 text-muted-foreground">
          <TerminalText
            label={
              'Choose event impact, chart markers and no-trade windows in the news overlay.'
            }
          />
        </p>
        <ControlButton
          type="button"
          className="chart-settings-dialog__secondary"
          onClick={() => {
            onClose();
            onOpenNewsConfig();
          }}
        >
          <CalendarDays className="h-3.5 w-3.5" />
          <TerminalText label={'Configure news overlay'} />
        </ControlButton>
      </Section>
    </>
  );
}
