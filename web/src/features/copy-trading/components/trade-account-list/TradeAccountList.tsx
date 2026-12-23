import { ArrowUpRight, Server } from 'lucide-react';
import { useState } from 'react';

import { Button, Chip, Tooltip } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { ChallengeRulesForm } from '../../../challenge-levels/components/challenge-rules-form/ChallengeRulesForm.tsx';
import { ChallengeStatus } from '../../../challenge-levels/components/challenge-status/ChallengeStatus.tsx';
import type { SummaryTradeAccount } from '../../types.ts';
import './trade-account-list.css';

const money = (value: number | undefined, currency = '') =>
  value == null
    ? '—'
    : `${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`.trim();

/**
 * Trade accounts with balance/equity, connection, read-only Algo Trading state
 * and, with live access, each account's own challenge levels.
 */
export function TradeAccountList({
  accounts,
  onConfigure,
  levels = false,
}: {
  accounts: readonly SummaryTradeAccount[];
  onConfigure: (instanceId: string) => void;
  levels?: boolean;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState<string | null>(null);
  if (!accounts.length) {
    return <p className="trade-account-list__muted">{t('copyNoTradeAccounts')}</p>;
  }

  return (
    <ul className="trade-account-list">
      {accounts.map((item) => (
        <li
          key={item.instanceId}
          data-testid={`trade-account-${item.instanceId}`}
        >
          <div className="trade-account-list__head">
            <span
              className="trade-account-list__avatar"
              aria-hidden="true"
            >
              {item.logoUrl ? (
                <img
                  src={item.logoUrl}
                  alt=""
                  referrerPolicy="no-referrer"
                />
              ) : (
                <Server size={16} />
              )}
            </span>
            <span className="trade-account-list__name">
              {item.name || item.server || t('copyUnknownState')}
              <span className="trade-account-list__muted">
                {item.account?.login
                  ? `#${item.account.login} · ${item.account.server ?? ''}`
                  : item.role}
              </span>
            </span>
            <span className="trade-account-list__badges">
              <Chip color={item.connected ? 'success' : 'danger'}>
                {item.connected ? t('copyConnected') : t('copyDisconnected')}
              </Chip>
              <Tooltip
                content={t('copyAlgoHint')}
                placement="top"
                wrapTrigger
              >
                <span data-testid={`algo-${item.instanceId}`}>
                  <Chip
                    color={
                      item.algoTradingEnabled === true
                        ? 'success'
                        : item.algoTradingEnabled === false
                          ? 'warning'
                          : 'default'
                    }
                  >
                    {t('copyAlgo')}{' '}
                    {item.algoTradingEnabled === true
                      ? t('copyOn')
                      : item.algoTradingEnabled === false
                        ? t('copyOff')
                        : '—'}
                  </Chip>
                </span>
              </Tooltip>
            </span>
            {levels && item.connected && (
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={editing === item.instanceId}
                onPress={() =>
                  setEditing((current) =>
                    current === item.instanceId ? null : item.instanceId,
                  )
                }
              >
                {t('challengeEdit')}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="trade-account-list__configure"
              aria-haspopup="dialog"
              onPress={() => onConfigure(item.instanceId)}
            >
              {t('copyConnectChart')}
              <ArrowUpRight
                size={12}
                aria-hidden="true"
              />
            </Button>
          </div>
          <dl className="trade-account-list__money">
            <dt>{t('copyBalance')}</dt>
            <dd>{money(item.account?.balance, item.account?.currency)}</dd>
            <dt>{t('copyEquity')}</dt>
            <dd>{money(item.account?.equity, item.account?.currency)}</dd>
          </dl>
          {levels && item.connected && <ChallengeStatus instanceId={item.instanceId} />}
          {levels && item.connected && editing === item.instanceId && (
            <ChallengeRulesForm
              instanceId={item.instanceId}
              balance={item.account?.balance}
            />
          )}
          {item.algoTradingEnabled === false && (
            <p className="trade-account-list__muted">{t('copyAlgoOffHint')}</p>
          )}
        </li>
      ))}
    </ul>
  );
}
