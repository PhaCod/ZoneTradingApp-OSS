import { useEffect, useMemo, useState } from 'react';

import { Alert, Button, Chip, Modal, Tabs } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { MarketSymbol } from '../../../market-data/api.ts';
import type { Workspaces } from '../../../workspaces/useWorkspaces.ts';
import { getAuthAccess } from '../../api.ts';
import { useTradingSummary } from '../../hooks/useTradingSummary.ts';
import type { AuthAccess, SummaryDataSource } from '../../types.ts';
import { DataSourceList } from '../data-source-list/DataSourceList.tsx';
import { TradeAccountList } from '../trade-account-list/TradeAccountList.tsx';
import { TradeRoutePanel } from '../trade-route-panel/TradeRoutePanel.tsx';
import './accounts-panel.css';

function accessSources(access: AuthAccess | null): SummaryDataSource[] {
  const ids = access?.dataSources ?? (access?.dataSource ? [access.dataSource] : []);

  return ids.map((id, index) => ({
    id,
    providerId:
      access?.dataProviderIds?.[index] ?? (id === 'default' ? 'mt5' : `mt5-${id}`),
    name: id,
    connected: null,
    default: id === access?.dataSource,
  }));
}

/** Chart sources and execution accounts; workspaces have their own navbar. */
export function AccountsPanel({
  workspace,
  symbols,
  onPaneSymbol,
  onClose,
}: {
  workspace: Workspaces;
  symbols: readonly MarketSymbol[];
  onPaneSymbol: (symbol: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState('sources');
  const [mapping, setMapping] = useState<string | null>(null);
  const { signedIn, summary, error, loading, reload } = useTradingSummary();
  const [access, setAccess] = useState<AuthAccess | null>(null);
  useEffect(() => {
    if (signedIn) {
      return;
    }
    const controller = new AbortController();
    getAuthAccess(controller.signal)
      .then(setAccess)
      .catch(() => setAccess(null));

    return () => controller.abort();
  }, [signedIn]);
  const layout = workspace.active.document.layout;
  const pane =
    layout.panes.find((item) => item.id === layout.activePaneId) ?? layout.panes[0];
  const activeSymbol = pane?.symbol ?? '';
  const accounts = useMemo(() => summary?.tradeAccounts ?? [], [summary]);
  const sources = summary?.dataSources ?? accessSources(access);
  const signIn = <p className="accounts-panel__muted">{t('copySignInRequired')}</p>;

  if (mapping && signedIn) {
    return (
      <TradeRoutePanel
        accounts={accounts}
        selectedAccount={mapping}
        onAccountChange={setMapping}
        activeSymbol={activeSymbol}
        sources={sources}
        symbols={symbols}
        onClose={() => setMapping(null)}
      />
    );
  }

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
      label={t('copyAccountsTitle')}
      title={t('copyAccountsTitle')}
      closeLabel={t('close')}
      className="accounts-panel"
      bodyClassName="accounts-panel__body"
    >
      {summary && (
        <div className="accounts-panel__mode">
          <Chip color={summary.user.mode === 'live' ? 'danger' : 'default'}>
            {summary.user.mode === 'live' ? t('copyLive') : t('copyPaper')}
          </Chip>
          <span className="accounts-panel__muted">
            {summary.user.liveTrading ? t('copyLiveGranted') : t('copyLiveNotGranted')}
          </span>
          <Button
            size="sm"
            variant="ghost"
            isDisabled={loading}
            onPress={reload}
          >
            {t('copyRefresh')}
          </Button>
        </div>
      )}
      {error && (
        <Alert
          status="danger"
          title={t('copyLoadFailed')}
          action={{ label: t('retry'), onPress: reload }}
        >
          {error}
        </Alert>
      )}
      <Tabs
        label={t('copyAccountsTitle')}
        value={tab}
        onChange={setTab}
        items={[
          {
            id: 'sources',
            label: t('copyDataSources'),
            content: (
              <DataSourceList
                sources={sources}
                activeSymbol={activeSymbol}
                symbols={symbols}
                onSwitch={onPaneSymbol}
              />
            ),
          },
          {
            id: 'accounts',
            label: t('copyTradeAccounts'),
            content: signedIn ? (
              <TradeAccountList
                accounts={accounts}
                onConfigure={setMapping}
                levels={!!summary?.user.liveTrading}
              />
            ) : (
              signIn
            ),
          },
        ]}
      />
    </Modal>
  );
}
