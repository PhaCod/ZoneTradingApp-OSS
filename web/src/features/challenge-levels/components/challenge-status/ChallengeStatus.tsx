import { Chip } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import {
  challengeErrorKey,
  useChallengeMetrics,
} from '../../hooks/useChallengeMetrics.ts';
import type { ChallengeMetrics } from '../../types.ts';
import './challenge-status.css';

const amount = (value: number | null | undefined, currency?: string | null) =>
  value == null
    ? '—'
    : `${value.toLocaleString(undefined, { maximumFractionDigits: 0 })} ${currency ?? ''}`.trim();

function StatusBody({ metrics }: { metrics: ChallengeMetrics }) {
  const { t } = useI18n();
  const breached = metrics.dailyLossBreached || metrics.maxLossBreached;
  const progress =
    metrics.targetProgress == null ? null : Math.round(metrics.targetProgress * 100);

  return (
    <div className="challenge-status__row">
      <dl className="challenge-status__values">
        <dt>{t('challengeDailyLeft')}</dt>
        <dd data-breached={metrics.dailyLossBreached || undefined}>
          {amount(metrics.dailyLossRemaining, metrics.currency)}
        </dd>
        <dt>{t('challengeMaxLeft')}</dt>
        <dd data-breached={metrics.maxLossBreached || undefined}>
          {amount(metrics.maxLossRemaining, metrics.currency)}
        </dd>
        <dt>{t('challengeTarget')}</dt>
        <dd>{progress == null ? t('challengeNoTarget') : `${progress}%`}</dd>
      </dl>
      {breached && <Chip color="danger">{t('challengeBreached')}</Chip>}
      {!breached && metrics.profitTargetReached && (
        <Chip color="success">{t('challengeTargetReached')}</Chip>
      )}
    </div>
  );
}

/** Compact live status of one account's challenge levels (read-only). */
export function ChallengeStatus({ instanceId }: { instanceId: string }) {
  const { t } = useI18n();
  const { metrics, error } = useChallengeMetrics(instanceId);
  if (metrics?.configured) {
    return (
      <div
        className="challenge-status"
        data-testid={`challenge-status-${instanceId}`}
      >
        <StatusBody metrics={metrics} />
      </div>
    );
  }

  return (
    <p
      className="challenge-status challenge-status__muted"
      data-testid={`challenge-status-${instanceId}`}
    >
      {error != null
        ? t(challengeErrorKey(error))
        : metrics
          ? t('challengeNotConfigured')
          : '…'}
    </p>
  );
}
