import { useMemo, useState, type ReactNode } from 'react';

import {
  Alert,
  Button,
  NumberField,
  Select,
  Switch,
  type SelectOption,
} from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { MessageKey } from '../../../../shared/i18n/types.ts';
import { challengeErrorKey } from '../../hooks/useChallengeMetrics.ts';
import { useChallengeRules } from '../../hooks/useChallengeRules.ts';
import {
  applyPreset,
  defaultRules,
  editRules,
  PRESET_IDS,
  RESET_TIME_ZONES,
  validRules,
} from '../../model/presets.ts';
import type {
  ChallengePresetId,
  ChallengeRules,
  DailyBasis,
  MaxLossMode,
} from '../../types.ts';
import './challenge-rules-form.css';

const PRESET_LABELS: Record<ChallengePresetId, MessageKey> = {
  'ftmo-2step-phase1': 'challengePresetPhase1',
  'ftmo-2step-phase2': 'challengePresetPhase2',
  'ftmo-funded': 'challengePresetFunded',
  custom: 'challengePresetCustom',
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="challenge-rules-form__row">
      <span className="challenge-rules-form__label">{label}</span>
      <div className="challenge-rules-form__control">{children}</div>
    </div>
  );
}

/** Editable per-account challenge rules; saved revisioned in Core per MT5 login. */
export function ChallengeRulesForm({
  instanceId,
  balance,
}: {
  instanceId: string;
  balance?: number;
}) {
  const { t } = useI18n();
  const { document, error, loading, saving, save, reload } =
    useChallengeRules(instanceId);
  const [draft, setDraft] = useState<{ key: string; rules: ChallengeRules } | null>(null);
  const sourceKey = document
    ? `${document.login}@${document.server}:${document.revision}`
    : '';
  const rules =
    draft?.key === sourceKey ? draft.rules : (document?.rules ?? defaultRules(balance));
  const change = (next: ChallengeRules) => setDraft({ key: sourceKey, rules: next });
  const presetOptions = useMemo<SelectOption[]>(
    () => PRESET_IDS.map((id) => ({ value: id, label: t(PRESET_LABELS[id]) })),
    [t],
  );
  const zoneOptions = useMemo<SelectOption[]>(() => {
    const zones = new Set<string>(RESET_TIME_ZONES);
    zones.add(rules.dailyResetTimeZone);

    return [...zones].map((zone) => ({ value: zone, label: zone }));
  }, [rules.dailyResetTimeZone]);
  const valid = validRules(rules);
  const dirty = draft?.key === sourceKey || !document?.rules;

  if (loading) {
    return <p className="challenge-rules-form__muted">…</p>;
  }
  if (!document) {
    return (
      <Alert
        status="warning"
        title={t('challengeTitle')}
        action={{ label: t('challengeReload'), onPress: reload }}
      >
        {t(challengeErrorKey(error))}
      </Alert>
    );
  }

  return (
    <div
      className="challenge-rules-form"
      data-testid={`challenge-rules-${instanceId}`}
    >
      <p className="challenge-rules-form__muted">
        {t('challengeAccount')} #{document.login} · {document.server}
      </p>
      {error != null && (
        <Alert
          status="danger"
          title={t('challengeTitle')}
          action={{ label: t('challengeReload'), onPress: reload }}
        >
          {t(challengeErrorKey(error))}
        </Alert>
      )}
      <div className="challenge-rules-form__rows">
        <Field label={t('challengePreset')}>
          <Select
            label={t('challengePreset')}
            labelHidden
            value={rules.preset}
            options={presetOptions}
            onChange={(value) => change(applyPreset(rules, value as ChallengePresetId))}
          />
        </Field>
        <Field label={t('challengeInitialBalance')}>
          <NumberField
            label={t('challengeInitialBalance')}
            labelHidden
            value={rules.initialBalance}
            min={0}
            step={1}
            onChange={(value) => change(editRules(rules, { initialBalance: value }))}
          />
        </Field>
        <Field label={t('challengeDailyLoss')}>
          <NumberField
            label={t('challengeDailyLoss')}
            labelHidden
            value={rules.dailyLossPercent}
            min={0}
            max={100}
            step={0.1}
            onChange={(value) => change(editRules(rules, { dailyLossPercent: value }))}
          />
        </Field>
        <Field label={t('challengeMaxLoss')}>
          <NumberField
            label={t('challengeMaxLoss')}
            labelHidden
            value={rules.maxLossPercent}
            min={0}
            max={100}
            step={0.1}
            onChange={(value) => change(editRules(rules, { maxLossPercent: value }))}
          />
        </Field>
        <Field label={t('challengeMaxLossMode')}>
          <Select
            label={t('challengeMaxLossMode')}
            labelHidden
            value={rules.maxLossMode}
            options={[
              { value: 'static', label: t('challengeStatic') },
              { value: 'trailing', label: t('challengeTrailing') },
            ]}
            onChange={(value) =>
              change(editRules(rules, { maxLossMode: value as MaxLossMode }))
            }
          />
        </Field>
        <Field label={t('challengeDailyBasis')}>
          <Select
            label={t('challengeDailyBasis')}
            labelHidden
            value={rules.dailyBasis}
            options={[
              { value: 'balance', label: t('challengeBasisBalance') },
              { value: 'max', label: t('challengeBasisMax') },
            ]}
            onChange={(value) =>
              change(editRules(rules, { dailyBasis: value as DailyBasis }))
            }
          />
        </Field>
        <Field label={t('challengeResetZone')}>
          <Select
            label={t('challengeResetZone')}
            labelHidden
            value={rules.dailyResetTimeZone}
            options={zoneOptions}
            onChange={(value) => change(editRules(rules, { dailyResetTimeZone: value }))}
          />
        </Field>
        <Field label={t('challengeProfitTarget')}>
          <div className="challenge-rules-form__target">
            {rules.profitTargetPercent !== null && (
              <NumberField
                label={t('challengeProfitTarget')}
                labelHidden
                value={rules.profitTargetPercent}
                min={0}
                max={1000}
                step={0.1}
                onChange={(value) =>
                  change(editRules(rules, { profitTargetPercent: value }))
                }
              />
            )}
            <Switch
              label={t('challengeProfitTargetEnabled')}
              labelHidden
              className="challenge-rules-form__switch"
              checked={rules.profitTargetPercent !== null}
              onChange={(on) =>
                change(editRules(rules, { profitTargetPercent: on ? 10 : null }))
              }
            />
          </div>
        </Field>
      </div>
      {rules.dailyBasis === 'max' && (
        <p className="challenge-rules-form__muted">{t('challengeBasisMaxHint')}</p>
      )}
      {!valid && <p className="challenge-rules-form__error">{t('challengeInvalid')}</p>}
      <div className="challenge-rules-form__actions">
        {document.rules && (
          <Button
            size="sm"
            variant="ghost"
            isDisabled={saving}
            onPress={() => void save(null)}
          >
            {t('challengeClear')}
          </Button>
        )}
        <Button
          size="sm"
          variant="primary"
          isDisabled={saving || !valid || !dirty}
          onPress={() => void save(rules)}
        >
          {t('challengeSave')}
        </Button>
      </div>
    </div>
  );
}
