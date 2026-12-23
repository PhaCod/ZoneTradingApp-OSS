import { ArrowLeft, LogIn, OctagonAlert, Plus, Wallet } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { navigate } from '../../shared/navigation/navigation.ts';
import { Alert, Button, Tabs } from '../../shared/ui/index.ts';
import { useSession } from '../auth/session.ts';
import { MarketCacheManagerPanel } from '../market-cache/MarketCacheManagerPanel.tsx';
import { OptionsWorkspaceSection } from '../options/OptionsWorkspaceSection.tsx';
import { AddConnectionWizard } from './AddConnectionWizard.tsx';
import {
  emergencyFlattenPortfolio,
  getPortfolioAllocation,
  getPortfolioHistory,
  getPortfolioHoldings,
  getPortfolioSummary,
  getVaultStatus,
  listConnections,
} from './api.ts';
import { PortfolioDashboard } from './PortfolioDashboard.tsx';
import {
  PortfolioHoldingsPanel,
  type SelectedBrokerFilter,
} from './PortfolioHoldingsPanel.tsx';
import { PortfolioNavChart } from './PortfolioNavChart.tsx';
import type {
  ConnectionRecord,
  PortfolioAllocationResponse,
  PortfolioHistoryResponse,
  PortfolioHoldingsResponse,
  PortfolioSummaryResponse,
  ReportingCurrency,
  VaultStatus,
} from './types.ts';
import { VaultStatusBar } from './VaultStatusBar.tsx';

interface PortfolioPageProps {
  onReady?: () => void;
}

export function PortfolioPage({ onReady }: PortfolioPageProps) {
  const session = useSession();
  const [activeTab, setActiveTab] = useState<'overview' | 'options' | 'cache'>('overview');
  const [currency, setCurrency] = useState<ReportingCurrency>('USD');
  const [wizardOpen, setWizardOpen] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  const [vaultStatus, setVaultStatus] = useState<VaultStatus | null>(null);
  const [connections, setConnections] = useState<ConnectionRecord[]>([]);
  const [connectionsVaultLocked, setConnectionsVaultLocked] = useState(false);
  const [summary, setSummary] = useState<PortfolioSummaryResponse | null>(null);
  const [historyResponse, setHistoryResponse] =
    useState<PortfolioHistoryResponse | null>(null);
  const [holdingsResponse, setHoldingsResponse] =
    useState<PortfolioHoldingsResponse | null>(null);
  const [allocationResponse, setAllocationResponse] =
    useState<PortfolioAllocationResponse | null>(null);
  const [selectedBroker, setSelectedBroker] =
    useState<SelectedBrokerFilter | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmFlattenOpen, setConfirmFlattenOpen] = useState(false);
  const [flattening, setFlattening] = useState(false);
  const [flattenNotice, setFlattenNotice] = useState<string | null>(null);

  useEffect(() => {
    onReady?.();
  }, [onReady]);

  const triggerRefresh = useCallback(() => {
    setRefreshTick((tick) => tick + 1);
  }, []);

  useEffect(() => {
    if (!session) {
      return;
    }

    let active = true;

    const loadAll = async () => {
      await Promise.resolve();
      if (!active) {
        return;
      }
      setLoading(true);
      setLoadError(null);

      try {
        const [vault, connRes, summaryRes, historyRes, holdingsRes, allocRes] =
          await Promise.all([
            getVaultStatus(),
            listConnections(),
            getPortfolioSummary(currency),
            Promise.resolve(getPortfolioHistory(200)).catch(() => null),
            Promise.resolve(getPortfolioHoldings({ currency })).catch(() => null),
            Promise.resolve(getPortfolioAllocation(currency)).catch(() => null),
          ]);

        if (!active) {
          return;
        }
        setVaultStatus(vault);
        setConnections(connRes.connections);
        setConnectionsVaultLocked(connRes.vaultLocked);
        setSummary(summaryRes);
        setHistoryResponse(historyRes ?? null);
        setHoldingsResponse(holdingsRes);
        setAllocationResponse(allocRes);
      } catch (err) {
        if (!active) {
          return;
        }
        setLoadError(
          err instanceof Error
            ? err.message
            : 'Failed to load portfolio and broker connections.',
        );
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };

    void loadAll();

    return () => {
      active = false;
    };
  }, [session, currency, refreshTick]);

  const handleVaultChanged = (nextStatus: VaultStatus) => {
    setVaultStatus(nextStatus);
    setConnectionsVaultLocked(nextStatus.locked);
    triggerRefresh();
  };

  const handleEmergencyFlatten = async () => {
    setFlattening(true);
    setFlattenNotice(null);
    try {
      const res = await emergencyFlattenPortfolio({ activateKillSwitch: true });
      setFlattenNotice(
        `Emergency Flatten complete (${res.elapsedMs}ms): closed ${res.closedPositions} positions, cancelled ${res.cancelledOrders} orders.`,
      );
      setConfirmFlattenOpen(false);
      triggerRefresh();
    } catch (err) {
      setFlattenNotice(
        err instanceof Error ? err.message : 'Emergency Flatten failed.',
      );
    } finally {
      setFlattening(false);
    }
  };

  const effectiveVaultLocked = vaultStatus?.locked ?? connectionsVaultLocked;

  return (
    <div className="min-h-full bg-[var(--background)] text-[var(--foreground)]">
      <div className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--background)]/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <Wallet
                size={18}
                className="text-[var(--accent)]"
                aria-hidden="true"
              />
              <div>
                <h1 className="text-base font-semibold leading-tight">
                  Portfolio &amp; Connections
                </h1>
                <p className="text-xs text-[var(--muted)]">
                  Encrypted Local Vault, Multi-Broker Connections &amp; Unified Net Worth
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {session ? (
              <>
                <span className="hidden text-xs text-[var(--muted)] sm:inline">
                  {session.user.email}
                </span>
                {confirmFlattenOpen ? (
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    data-testid="confirm-flatten-btn"
                    isDisabled={flattening}
                    onPress={() => {
                      void handleEmergencyFlatten();
                    }}
                  >
                    <OctagonAlert size={14} />
                    <span>{flattening ? 'Flattening…' : 'Confirm Flatten All'}</span>
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    data-testid="emergency-flatten-btn"
                    onPress={() => setConfirmFlattenOpen(true)}
                  >
                    <OctagonAlert size={14} />
                    <span>Emergency Flatten</span>
                  </Button>
                )}
                <Button
                  type="button"
                  variant={wizardOpen ? 'secondary' : 'primary'}
                  size="sm"
                  onPress={() => setWizardOpen((open) => !open)}
                >
                  <Plus size={14} />
                  <span>{wizardOpen ? 'Hide Wizard' : 'Add Broker Account'}</span>
                </Button>
              </>
            ) : (
              <span className="text-xs text-[var(--muted)]">Not signed in</span>
            )}
          </div>
        </div>
      </div>

      <main className="mx-auto max-w-6xl space-y-5 px-4 py-6">
        {flattenNotice && (
          <Alert
            status="warning"
            title="Emergency Flatten"
            data-testid="emergency-flatten-notice"
          >
            {flattenNotice}
          </Alert>
        )}
        {!session ? (
          <section
            aria-label="Sign in required"
            className="mx-auto max-w-md rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center"
          >
            <LogIn
              size={28}
              className="mx-auto mb-3 text-[var(--accent)]"
              aria-hidden="true"
            />
            <h2 className="text-base font-semibold">Sign in to access Portfolio &amp; Connections</h2>
            <p className="mt-2 text-xs text-[var(--muted)]">
              A signed-in account session is required to unlock your encrypted Local Vault,
              manage broker API keys, and view your unified multi-broker portfolio.
            </p>
            <div className="mt-4 flex justify-center">
              <Button
                type="button"
                variant="primary"
                onPress={() => navigate('/chart')}
              >
                <ArrowLeft size={14} />
                <span>Use Sign In in the top bar</span>
              </Button>
            </div>
          </section>
        ) : (
          <>
            {loadError && (
              <Alert
                status="danger"
                title="Unable to sync portfolio"
                onDismiss={() => setLoadError(null)}
              >
                {loadError}
              </Alert>
            )}

            <Tabs
              label="Portfolio & tools"
              value={activeTab}
              onChange={(key) => setActiveTab(key as 'overview' | 'options' | 'cache')}
              items={[
                { id: 'overview', label: 'Overview & Holdings' },
                { id: 'options', label: 'Option Chain & Greeks' },
                { id: 'cache', label: 'Local Data Cache' },
              ]}
            />

            {activeTab === 'overview' && (
              <>
                <VaultStatusBar
                  vaultStatus={vaultStatus}
                  loading={loading}
                  onVaultChanged={handleVaultChanged}
                />

                {wizardOpen && (
                  <AddConnectionWizard
                    vaultLocked={effectiveVaultLocked}
                    onClose={() => setWizardOpen(false)}
                    onConnected={triggerRefresh}
                  />
                )}

                <PortfolioDashboard
                  currency={currency}
                  onCurrencyChange={setCurrency}
                  summary={summary}
                  connections={connections}
                  vaultLocked={effectiveVaultLocked}
                  loading={loading}
                  onRefresh={triggerRefresh}
                  onInspectAccount={(broker) => setSelectedBroker(broker)}
                />

                <PortfolioNavChart
                  snapshots={historyResponse?.snapshots ?? []}
                  currency={currency}
                  loading={loading}
                />

                <PortfolioHoldingsPanel
                  currency={currency}
                  holdingsResponse={holdingsResponse}
                  allocationResponse={allocationResponse}
                  selectedBroker={selectedBroker}
                  onClearBroker={() => setSelectedBroker(null)}
                  onPositionClosed={triggerRefresh}
                />
              </>
            )}

            {activeTab === 'options' && <OptionsWorkspaceSection />}

            {activeTab === 'cache' && <MarketCacheManagerPanel />}
          </>
        )}
      </main>
    </div>
  );
}
