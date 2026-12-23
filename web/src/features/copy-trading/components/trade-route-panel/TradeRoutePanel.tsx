import { ArrowLeft } from 'lucide-react';

import { Alert, Button, Chip, Modal, Select } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { MarketSymbol } from '../../../market-data/api.ts';
import type { SummaryDataSource, SummaryTradeAccount } from '../../types.ts';
import { TradeRouteEditor } from '../trade-route-editor/TradeRouteEditor.tsx';
import './trade-route-panel.css';

export function TradeRoutePanel({
  accounts,
  selectedAccount,
  onAccountChange,
  activeSymbol,
  sources,
  symbols,
  onClose,
}: {
  accounts: readonly SummaryTradeAccount[];
  selectedAccount: string;
  onAccountChange: (id: string) => void;
  activeSymbol: string;
  sources: readonly SummaryDataSource[];
  symbols: readonly MarketSymbol[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  const account = accounts.find((item) => item.instanceId === selectedAccount);

  return (
    <Modal
      hideTrigger
      hideFooter
      isOpen
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      label={t('copyMatchSymbolsTitle')}
      title={t('copyMatchSymbolsTitle')}
      closeLabel={t('close')}
      className="trade-route-panel"
      bodyClassName="trade-route-panel__body"
    >
      <div className="trade-route-panel__toolbar">
        <Button
          variant="ghost"
          size="sm"
          onPress={onClose}
        >
          <ArrowLeft
            size={14}
            aria-hidden="true"
          />
          {t('copyAccountsTitle')}
        </Button>
        <Select
          label={t('copyTradeAccounts')}
          labelHidden
          value={selectedAccount}
          options={accounts.map((item) => ({
            value: item.instanceId,
            label: `${item.name || item.server || t('copyUnknownState')}${item.account?.login ? ` · #${item.account.login}` : ''}${item.account?.server ? ` · ${item.account.server}` : ''}`,
          }))}
          onChange={onAccountChange}
        />
        {account && (
          <Chip color={account.connected ? 'success' : 'danger'}>
            {account.connected ? t('copyConnected') : t('copyDisconnected')}
          </Chip>
        )}
      </div>
      {account?.algoTradingEnabled === false && (
        <Alert
          status="warning"
          title={`${t('copyAlgo')} ${t('copyOff')}`}
        >
          {t('copyAlgoOffHint')}
        </Alert>
      )}
      {account ? (
        <TradeRouteEditor
          key={account.instanceId}
          instanceId={account.instanceId}
          accountName={account.name || account.server || t('copyUnknownState')}
          accountLogo={account.logoUrl}
          activeSymbol={activeSymbol}
          sources={sources}
          symbols={symbols}
        />
      ) : (
        <p>{t('copyNoTradeAccounts')}</p>
      )}
    </Modal>
  );
}
