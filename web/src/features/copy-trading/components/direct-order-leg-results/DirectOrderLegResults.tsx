import { Alert, Chip } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { legPresentation, summarizeLegs, tradingBlockKey } from '../../model/legs.ts';
import type { TradeOrderLeg } from '../../types.ts';
import './direct-order-leg-results.css';

/** Per-account result of a direct order. Nothing here resends. */
export function DirectOrderLegResults({
  legs,
  accountName,
}: {
  legs: readonly TradeOrderLeg[];
  accountName?: (instanceId: string) => string;
}) {
  const { t } = useI18n();
  const summary = summarizeLegs(legs);

  return (
    <div
      className="direct-order-leg-results"
      data-testid="direct-order-legs"
    >
      {summary.needsCheck && (
        <Alert
          status="warning"
          title={t('copyLegUnknownTitle')}
        >
          {t('copyLegUnknownHint')}
        </Alert>
      )}
      <ul className="direct-order-leg-results__list">
        {legs.map((leg) => {
          const view = legPresentation(leg);
          const blockKey = tradingBlockKey(leg.message);

          return (
            <li
              key={`${leg.instanceId}:${leg.requestId ?? ''}`}
              className="direct-order-leg-results__row"
              data-status={view.status}
            >
              <span className="direct-order-leg-results__account">
                {accountName?.(leg.instanceId) ?? leg.instanceId}
              </span>
              <Chip color={view.tone}>{t(view.label)}</Chip>
              <span className="direct-order-leg-results__detail">
                {[
                  leg.mappedSymbol ?? leg.symbol,
                  leg.volume != null ? `${leg.volume} ${t('copyLots')}` : null,
                  leg.price != null ? `@ ${leg.price}` : null,
                  leg.ticket != null ? `#${leg.ticket}` : null,
                  leg.latencyMs != null ? `${leg.latencyMs} ms` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {(leg.code != null || leg.message) && view.status !== 'ok' && (
                <span className="direct-order-leg-results__message">
                  {blockKey
                    ? t(blockKey)
                    : [leg.code, leg.message]
                        .filter((item) => item != null && item !== '')
                        .join(': ')}
                </span>
              )}
              {view.hint && view.status === 'pending' && (
                <span className="direct-order-leg-results__message">{t(view.hint)}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
