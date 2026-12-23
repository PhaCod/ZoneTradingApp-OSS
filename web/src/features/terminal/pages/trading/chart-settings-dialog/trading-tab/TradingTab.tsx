import { type ChartPreferences } from '../../../../hooks/useChartPreferences.ts';
import { type ChartColors } from '../../constants.ts';
import { useUpdateChartPreferences } from '../context.ts';
import {
  ColorRow,
  NumberSetting,
  Section,
  ToggleRow,
} from '../fields/ChartSettingsFields.tsx';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { useI18n } from '../../../../../../shared/i18n/useI18n.ts';
import { ChallengeRulesForm } from '../../../../../challenge-levels/components/challenge-rules-form/ChallengeRulesForm.tsx';

export function TradingTab({
  prefs: p,
  theme,
  hasAccount,
  challengeInstanceId,
  challengeBalance,
}: {
  prefs: ChartPreferences;
  theme: ChartColors;
  hasAccount: boolean;
  challengeInstanceId?: string | null;
  challengeBalance?: number;
}) {
  const text = useTerminalText();
  const { t } = useI18n();
  const set = useUpdateChartPreferences();

  return (
    <>
      <Section
        title={text('Positions & orders')}
        guide="positions"
      >
        <ToggleRow
          label={text('Show positions and orders')}
          hint={text('Entry, TP and SL lines with drag-to-edit')}
          checked={p.overlayPositionsOnChart}
          onChange={(v) => set({ overlayPositionsOnChart: v })}
        />
        <ColorRow
          label={text('Long position color')}
          pref="colorPositionLong"
          value={p.colorPositionLong}
          fallback={p.accentColor || theme.positionLong}
        />
        <ColorRow
          label={text('Short position color')}
          pref="colorPositionShort"
          value={p.colorPositionShort}
          fallback={theme.positionShort}
        />
        <ColorRow
          label={text('Pending order color')}
          pref="colorOrderLine"
          value={p.colorOrderLine}
          fallback={theme.orderLine}
        />
        <ColorRow
          label={text('Take profit color')}
          pref="colorTpLine"
          value={p.colorTpLine}
          fallback={p.accentColor || theme.tpLine}
        />
        <ColorRow
          label={text('Stop loss color')}
          pref="colorSlLine"
          value={p.colorSlLine}
          fallback={theme.slLine}
        />
        <NumberSetting
          label={text('Order level label left margin')}
          value={p.orderLevelLabelMarginLeft}
          min={0}
          max={200}
          onChange={(value) => set({ orderLevelLabelMarginLeft: value })}
        />
      </Section>
      <Section
        title={text('Account levels')}
        guide="levels"
      >
        <ToggleRow
          label={text('Show challenge levels')}
          checked={p.challengeOverlay}
          disabled={!hasAccount}
          hint={!hasAccount ? t('challengeNeedsMt5') : undefined}
          onChange={(v) => set({ challengeOverlay: v })}
        />
        <ToggleRow
          label={text('Daily loss limit')}
          checked={p.challengeDailyLossLine}
          disabled={!p.challengeOverlay || !hasAccount}
          onChange={(v) => set({ challengeDailyLossLine: v })}
        />
        <ToggleRow
          label={text('Max drawdown')}
          checked={p.challengeMaxDrawdownLine}
          disabled={!p.challengeOverlay || !hasAccount}
          onChange={(v) => set({ challengeMaxDrawdownLine: v })}
        />
        <ToggleRow
          label={text('Profit target')}
          checked={p.challengeProfitTargetLine}
          disabled={!p.challengeOverlay || !hasAccount}
          onChange={(v) => set({ challengeProfitTargetLine: v })}
        />
        {hasAccount && (
          <p className="chart-settings-dialog__hint">{t('challengeLinesHint')}</p>
        )}
      </Section>
      {challengeInstanceId && (
        <Section
          title={t('challengeRules')}
          guide="challenge"
        >
          <ChallengeRulesForm
            instanceId={challengeInstanceId}
            balance={challengeBalance}
          />
        </Section>
      )}
    </>
  );
}
