import { useState } from 'react';
import { Check, ChevronDown, CircleDollarSign } from 'lucide-react';

import { Button, Chip, Popover } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { SummaryTradeAccount } from '../../types.ts';
import './order-target-select.css';

/** Select individual trade-account targets for one order. */
export function OrderTargetSelect({
  accounts,
  accountIds,
  activeAccountId,
  onChange,
  isDisabled,
}: {
  accounts: readonly SummaryTradeAccount[];
  accountIds: readonly string[];
  activeAccountId?: string;
  onChange: (accountIds: string[]) => void;
  isDisabled?: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const selectedAccounts = accounts.filter((item) =>
    accountIds.includes(item.instanceId),
  );
  const activeAccount = accounts.find((item) => item.instanceId === activeAccountId);
  const target =
    selectedAccounts.length === 1
      ? selectedAccounts[0]
      : !accountIds.length
        ? activeAccount
        : undefined;
  const value =
    selectedAccounts.length > 1
      ? t('copySelectedAccounts')
      : target?.server || target?.name || t('copySingleAccount');

  return (
    <Popover
      label={t('copyOrderTarget')}
      isDisabled={isDisabled}
      triggerContent={
        <>
          <span className="order-target-select__caption">{t('copyOrderTarget')}</span>
          <span className="order-target-select__value">
            {target?.logoUrl && (
              <img
                src={target.logoUrl}
                alt=""
                referrerPolicy="no-referrer"
              />
            )}
            <span>{value}</span>
          </span>
          {selectedAccounts.length > 1 && (
            <span className="order-target-select__count">{selectedAccounts.length}</span>
          )}
          <ChevronDown
            className="order-target-select__chevron"
            size={12}
            aria-hidden="true"
          />
        </>
      }
      isOpen={open}
      onOpenChange={setOpen}
      contentClassName="order-target-select__content"
      triggerClassName="order-target-select__trigger"
    >
      <div
        className="order-target-select"
        role="group"
        aria-label={t('copyTargetAccounts')}
      >
        <div className="order-target-select__section">{t('copyTradeAccounts')}</div>
        <Button
          size="sm"
          className="order-target-select__account"
          data-selected={accountIds.length === 0}
          aria-pressed={accountIds.length === 0}
          isDisabled={isDisabled}
          variant="ghost"
          onPress={() => {
            onChange([]);
            setOpen(false);
          }}
        >
          <Check
            className="order-target-select__check"
            size={13}
            aria-hidden="true"
          />
          <span className="order-target-select__identity">
            <strong>{t('copySingleAccount')}</strong>
            {activeAccount && <span>{activeAccount.server || activeAccount.name}</span>}
          </span>
        </Button>
        {accounts.map((item) => (
          <Button
            className="order-target-select__account"
            data-selected={accountIds.includes(item.instanceId)}
            key={item.instanceId}
            size="sm"
            variant="ghost"
            aria-pressed={accountIds.includes(item.instanceId)}
            isDisabled={isDisabled}
            onPress={() =>
              onChange(
                accountIds.includes(item.instanceId)
                  ? accountIds.filter((id) => id !== item.instanceId)
                  : [...accountIds, item.instanceId],
              )
            }
          >
            {item.logoUrl ? (
              <img
                className="order-target-select__logo"
                src={item.logoUrl}
                alt=""
                width={20}
                height={20}
                loading="lazy"
                referrerPolicy="no-referrer"
              />
            ) : (
              <CircleDollarSign
                className="order-target-select__logo-fallback"
                size={17}
                aria-hidden="true"
              />
            )}
            <span className="order-target-select__identity">
              <strong>{item.server || item.name || t('copyTradeAccounts')}</strong>
              {item.server && item.name && item.server !== item.name && (
                <span>{item.name}</span>
              )}
            </span>
            {item.algoTradingEnabled === false && (
              <Chip color="warning">{t('copyOff')}</Chip>
            )}
            <Check
              className="order-target-select__check"
              size={13}
              aria-hidden="true"
            />
          </Button>
        ))}
        {activeAccountId &&
          !accounts.some((item) => item.instanceId === activeAccountId) && (
            <p className="order-target-select__hint">{t('copyCurrentAccountOnly')}</p>
          )}
      </div>
    </Popover>
  );
}
