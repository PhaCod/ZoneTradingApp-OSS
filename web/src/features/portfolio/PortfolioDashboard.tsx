import {
  Activity,
  AlertTriangle,
  Clock,
  FlaskConical,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wallet,
  Wifi,
} from 'lucide-react';
import { useState } from 'react';

import { Alert, Button, Chip } from '../../shared/ui/index.ts';
import { deleteConnection, testConnection } from './api.ts';
import type {
  ConnectionRecord,
  PortfolioAccountRow,
  PortfolioBucketSummary,
  PortfolioSummaryResponse,
  ReportingCurrency,
  TestConnectionResponse,
  TradeMode,
} from './types.ts';

interface PortfolioDashboardProps {
  currency: ReportingCurrency;
  onCurrencyChange: (next: ReportingCurrency) => void;
  summary: PortfolioSummaryResponse | null;
  connections: ConnectionRecord[];
  vaultLocked: boolean;
  loading: boolean;
  onRefresh: () => void;
  onInspectAccount?: (broker: {
    providerId: string;
    accountId: string;
    label: string;
  }) => void;
}

interface UnifiedAccountRow {
  key: string;
  providerId: string;
  accountId: string;
  label: string;
  tradeMode: TradeMode;
  status: string;
  apiKeyPreview: string;
  currency: string;
  balance: number | null;
  equity: number | null;
  unrealizedPnl: number | null;
  canManage: boolean;
}

function formatMoney(value: number, currency: ReportingCurrency | string): string {
  const isVnd = currency.toUpperCase() === 'VND';
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: isVnd ? 0 : 2,
    maximumFractionDigits: isVnd ? 0 : 2,
  }).format(value);

  return isVnd ? `${formatted} VND` : `$${formatted}`;
}

function formatSignedMoney(value: number, currency: ReportingCurrency | string): string {
  const prefix = value > 0 ? '+' : '';

  return `${prefix}${formatMoney(value, currency)}`;
}

function modeBadgeColor(mode: TradeMode): 'danger' | 'warning' | 'default' {
  if (mode === 'real') {
    return 'danger';
  }
  if (mode === 'demo') {
    return 'warning';
  }

  return 'default';
}

function statusMeta(
  rawStatus: string,
  vaultLocked: boolean,
): { label: string; color: 'success' | 'warning' | 'danger' | 'default' } {
  const normalized = rawStatus.toLowerCase();
  if (vaultLocked || normalized.includes('locked')) {
    return { label: 'Vault Locked', color: 'warning' };
  }
  if (normalized === 'connected' || normalized === 'ok' || normalized === 'ready') {
    return { label: 'Connected', color: 'success' };
  }
  if (normalized === 'degraded' || normalized === 'error' || normalized === 'disconnected') {
    return { label: 'Degraded', color: 'danger' };
  }

  return { label: rawStatus || 'Unknown', color: 'default' };
}

function buildUnifiedRows(
  connections: ConnectionRecord[],
  accounts: PortfolioAccountRow[],
): UnifiedAccountRow[] {
  const rows = new Map<string, UnifiedAccountRow>();

  for (const conn of connections) {
    const key = `${conn.providerId}:${conn.accountId}`;
    rows.set(key, {
      key,
      providerId: conn.providerId,
      accountId: conn.accountId,
      label: conn.label || conn.accountId,
      tradeMode: conn.tradeMode,
      status: conn.status,
      apiKeyPreview: conn.apiKeyPreview || '—',
      currency: 'USD',
      balance: null,
      equity: null,
      unrealizedPnl: null,
      canManage: true,
    });
  }

  for (const acc of accounts) {
    const key = `${acc.providerId}:${acc.accountId}`;
    const existing = rows.get(key);
    if (existing) {
      rows.set(key, {
        ...existing,
        label: acc.label || existing.label,
        tradeMode: acc.tradeMode ?? existing.tradeMode,
        status: acc.status || existing.status,
        currency: acc.currency || existing.currency,
        balance: acc.balance,
        equity: acc.equity,
        unrealizedPnl: acc.unrealizedPnl,
      });
    } else {
      rows.set(key, {
        key,
        providerId: acc.providerId,
        accountId: acc.accountId,
        label: acc.label || acc.accountId,
        tradeMode: acc.tradeMode,
        status: acc.status,
        apiKeyPreview: '—',
        currency: acc.currency || 'USD',
        balance: acc.balance,
        equity: acc.equity,
        unrealizedPnl: acc.unrealizedPnl,
        canManage: acc.providerId !== 'paper' && acc.providerId !== 'mt5',
      });
    }
  }

  return Array.from(rows.values());
}

function SummaryBucketCard({
  title,
  badge,
  badgeColor,
  subtitle,
  bucket,
  currency,
  accentClass,
  icon,
}: {
  title: string;
  badge: string;
  badgeColor: 'danger' | 'default';
  subtitle: string;
  bucket: PortfolioBucketSummary;
  currency: ReportingCurrency;
  accentClass: string;
  icon: 'real' | 'virtual';
}) {
  return (
    <article
      aria-label={title}
      className={`rounded-xl border bg-[var(--surface)] p-5 ${accentClass}`}
    >
      <div className="mb-3 flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            {icon === 'real' ? (
              <Wallet
                size={16}
                className="text-emerald-500"
                aria-hidden="true"
              />
            ) : (
              <FlaskConical
                size={16}
                className="text-sky-500"
                aria-hidden="true"
              />
            )}
            <h2 className="text-sm font-semibold">{title}</h2>
          </div>
          <p className="mt-0.5 text-xs text-[var(--muted)]">{subtitle}</p>
        </div>
        <Chip color={badgeColor}>{badge}</Chip>
      </div>

      <p className="text-2xl font-bold tracking-tight">
        {formatMoney(bucket.netWorth, currency)}
      </p>

      <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-[var(--border)] pt-3 text-xs sm:grid-cols-4">
        <div>
          <dt className="text-[var(--muted)]">Equity</dt>
          <dd className="mt-0.5 font-semibold">
            {formatMoney(bucket.equity, currency)}
          </dd>
        </div>
        <div>
          <dt className="text-[var(--muted)]">Free Margin</dt>
          <dd className="mt-0.5 font-semibold">
            {formatMoney(bucket.freeMargin, currency)}
          </dd>
        </div>
        <div>
          <dt className="text-[var(--muted)]">Unrealized PnL</dt>
          <dd
            className={`mt-0.5 font-semibold ${
              bucket.unrealizedPnl >= 0 ? 'text-emerald-500' : 'text-rose-500'
            }`}
          >
            {formatSignedMoney(bucket.unrealizedPnl, currency)}
          </dd>
        </div>
        <div>
          <dt className="text-[var(--muted)]">Accounts</dt>
          <dd className="mt-0.5 font-semibold">{bucket.accountCount}</dd>
        </div>
      </dl>
    </article>
  );
}

function formatTestDetail(detail: unknown): string {
  if (typeof detail === 'string' && detail.trim()) {
    return detail;
  }
  if (detail && typeof detail === 'object') {
    const obj = detail as Record<string, unknown>;
    const msg = typeof obj.message === 'string' ? obj.message.trim() : '';
    const code = typeof obj.errorCode === 'string' ? obj.errorCode.trim() : '';
    if (msg && code) {
      return `${code}: ${msg}`;
    }
    if (msg) {
      return msg;
    }
    if (code) {
      return code;
    }
  }

  return 'Test failed';
}

const TRACKED_BROKERS = [
  { id: 'okx', label: 'OKX', matchers: ['okx'] },
  { id: 'bybit', label: 'Bybit', matchers: ['bybit'] },
  { id: 'binance', label: 'Binance', matchers: ['binance', 'binance-futures'] },
  { id: 'vn-dnse', label: 'DNSE', matchers: ['vn-dnse', 'vn-stock'] },
  { id: 'mt5', label: 'MT5', matchers: ['mt5'] },
  { id: 'alpaca', label: 'Alpaca', matchers: ['alpaca'] },
] as const;

function latencyChipColor(latencyMs: number): 'success' | 'warning' | 'danger' {
  if (latencyMs < 250) {
    return 'success';
  }
  if (latencyMs < 800) {
    return 'warning';
  }

  return 'danger';
}

function formatSyncTimestamp(asOfMs: number | undefined): string {
  if (typeof asOfMs !== 'number' || !Number.isFinite(asOfMs) || asOfMs <= 0) {
    return 'Not synced';
  }
  const dt = new Date(asOfMs);
  if (Number.isNaN(dt.getTime())) {
    return 'Not synced';
  }

  return dt.toISOString().slice(11, 19) + ' UTC';
}

const EMPTY_BUCKET: PortfolioBucketSummary = {
  netWorth: 0,
  balance: 0,
  equity: 0,
  freeMargin: 0,
  unrealizedPnl: 0,
  accountCount: 0,
};

export function PortfolioDashboard({
  currency,
  onCurrencyChange,
  summary,
  connections,
  vaultLocked,
  loading,
  onRefresh,
  onInspectAccount,
}: PortfolioDashboardProps) {
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<
      string,
      (TestConnectionResponse & { testedAtMs?: number }) | { ok: false; detail: string; testedAtMs?: number }
    >
  >({});
  const [actionError, setActionError] = useState<string | null>(null);

  const realSummary = summary?.realSummary ?? EMPTY_BUCKET;
  const virtualSummary = summary?.virtualSummary ?? EMPTY_BUCKET;
  const multiProviderExposures = (summary?.crossProviderExposure ?? []).filter(
    (item) => item.multiProvider,
  );
  const degradedAccounts = summary?.degradedAccounts ?? [];
  const rows = buildUnifiedRows(connections, summary?.accounts ?? []);

  const handleTest = async (row: UnifiedAccountRow) => {
    setTestingKey(row.key);
    setActionError(null);
    try {
      const result = await testConnection(row.providerId, row.accountId);
      setTestResults((current) => ({
        ...current,
        [row.key]: { ...result, testedAtMs: Date.now() },
      }));
    } catch (err) {
      setTestResults((current) => ({
        ...current,
        [row.key]: {
          ok: false,
          detail: err instanceof Error ? err.message : 'Connection test failed.',
          testedAtMs: Date.now(),
        },
      }));
    } finally {
      setTestingKey(null);
    }
  };

  const handleDelete = async (row: UnifiedAccountRow) => {
    setDeletingKey(row.key);
    setActionError(null);
    try {
      await deleteConnection(row.providerId, row.accountId);
      onRefresh();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to remove broker connection.',
      );
    } finally {
      setDeletingKey(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Reporting Currency Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-[var(--muted)]">
            Reporting Currency:
          </span>
          <div
            role="group"
            aria-label="Reporting currency selector"
            className="inline-flex gap-1"
          >
            <Button
              type="button"
              size="sm"
              variant={currency === 'USD' ? 'primary' : 'outline'}
              onPress={() => onCurrencyChange('USD')}
            >
              USD
            </Button>
            <Button
              type="button"
              size="sm"
              variant={currency === 'VND' ? 'primary' : 'outline'}
              onPress={() => onCurrencyChange('VND')}
            >
              VND
            </Button>
          </div>
        </div>

        <Button
          type="button"
          size="sm"
          variant="ghost"
          isDisabled={loading}
          onPress={onRefresh}
        >
          <RefreshCw size={14} />
          <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
        </Button>
      </div>

      {/* Strictly Separated Summary Cards */}
      <div className="grid gap-4 lg:grid-cols-2">
        <SummaryBucketCard
          title="Real Net Worth (REAL Only)"
          badge="REAL ONLY"
          badgeColor="danger"
          subtitle="Live funded broker accounts — never mixed with Demo or Paper"
          bucket={realSummary}
          currency={currency}
          accentClass="border-emerald-500/40"
          icon="real"
        />

        <SummaryBucketCard
          title="Virtual Accounts (DEMO / PAPER)"
          badge="VIRTUAL FUNDS"
          badgeColor="default"
          subtitle="Simulated Testnet, Demo, and Paper Broker balances"
          bucket={virtualSummary}
          currency={currency}
          accentClass="border-[var(--border)]"
          icon="virtual"
        />
      </div>

      {/* Cross-Provider Exposure Alert Card */}
      {multiProviderExposures.length > 0 && (
        <section
          aria-label="Cross-Provider Exposure Alert"
          className="rounded-xl border border-amber-500/60 bg-amber-500/10 p-4"
        >
          <div className="mb-2 flex items-center gap-2 text-amber-600 dark:text-amber-400">
            <AlertTriangle
              size={18}
              aria-hidden="true"
            />
            <h3 className="text-sm font-semibold">
              Cross-Provider Exposure Alert
            </h3>
          </div>
          <p className="mb-3 text-xs text-[var(--muted)]">
            The same underlying instrument is open across multiple brokers simultaneously.
            Monitor combined net and gross risk to avoid unintended over-leverage.
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            {multiProviderExposures.map((item) => (
              <div
                key={item.underlying}
                className="rounded-lg border border-amber-500/30 bg-[var(--surface)] p-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold">{item.underlying}</span>
                  <Chip color="warning">{item.positionsCount} positions</Chip>
                </div>
                <p className="mt-1 text-[var(--muted)]">
                  Providers: {item.providers.join(' + ')}
                </p>
                <div className="mt-2 flex flex-wrap gap-4">
                  <span>
                    Net Exposure:{' '}
                    <strong>{formatMoney(item.netExposureUsd, 'USD')}</strong>
                  </span>
                  <span>
                    Gross Exposure:{' '}
                    <strong>{formatMoney(item.grossExposureUsd, 'USD')}</strong>
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Degraded Accounts Notice */}
      {degradedAccounts.length > 0 && (
        <Alert
          status="warning"
          title={`${degradedAccounts.length} account(s) currently degraded`}
        >
          {degradedAccounts
            .map((item) => `${item.providerId}/${item.accountId}: ${item.reason}`)
            .join(' · ')}
        </Alert>
      )}

      {actionError && (
        <Alert
          status="danger"
          title="Connection action failed"
          onDismiss={() => setActionError(null)}
        >
          {actionError}
        </Alert>
      )}

      {/* Broker Health & Ping Strip */}
      <section
        aria-label="Broker Health and Ping"
        data-testid="broker-health-strip"
        className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4"
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wifi
              size={15}
              className="text-[var(--accent)]"
              aria-hidden="true"
            />
            <h3 className="text-sm font-semibold">Broker Health &amp; Ping</h3>
          </div>
          <span
            className="inline-flex items-center gap-1 text-[11px] text-[var(--muted)]"
            data-testid="broker-last-synced"
          >
            <Clock size={12} aria-hidden="true" />
            Last synced: {formatSyncTimestamp(summary?.asOfMs)}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {TRACKED_BROKERS.map((broker) => {
            const matchedRows = rows.filter((row) =>
              (broker.matchers as readonly string[]).includes(
                row.providerId.toLowerCase(),
              ),
            );
            const hasDegraded = degradedAccounts.some((item) =>
              (broker.matchers as readonly string[]).includes(
                item.providerId.toLowerCase(),
              ),
            );
            const firstTested = matchedRows
              .map((row) => testResults[row.key])
              .find((res): res is TestConnectionResponse & { testedAtMs?: number } => Boolean(res && res.ok));

            const firstRow = matchedRows[0];
            const badge = !firstRow
              ? { label: 'Idle', color: 'default' as const }
              : hasDegraded
                ? { label: 'Degraded', color: 'danger' as const }
                : statusMeta(firstRow.status, vaultLocked);

            const syncTs = firstTested?.testedAtMs ?? summary?.asOfMs;

            return (
              <div
                key={broker.id}
                data-testid={`broker-health-${broker.id}`}
                className="flex flex-col justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)]/40 p-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold">{broker.label}</span>
                  <Chip color={badge.color}>{badge.label}</Chip>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--muted)]">
                  <span>
                    {matchedRows.length > 0
                      ? formatSyncTimestamp(syncTs)
                      : 'Not linked'}
                  </span>
                  <span data-testid={`broker-ping-${broker.id}`}>
                    {firstTested && Number.isFinite(firstTested.latencyMs) ? (
                      <Chip color={latencyChipColor(firstTested.latencyMs)}>
                        {Math.round(firstTested.latencyMs)}ms
                      </Chip>
                    ) : (
                      <Chip color="default">
                        {matchedRows.length > 0 ? 'Ready' : '—'}
                      </Chip>
                    )}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Connected Accounts Table */}
      <section
        aria-label="Connected Accounts"
        className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4"
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">Connected Accounts by Provider</h3>
            <p className="text-xs text-[var(--muted)]">
              Encrypted credentials stay inside your Local Vault. Only masked key previews are shown.
            </p>
          </div>
          <Chip color="default">{rows.length} total</Chip>
        </div>

        {rows.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[var(--border)] p-6 text-center text-xs text-[var(--muted)]">
            No broker accounts connected yet. Click &ldquo;+ Add Broker Account&rdquo; above
            to connect Binance, VN Stocks (DNSE / SSI), MetaTrader 5, or Paper Broker.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border)] text-[var(--muted)]">
                  <th className="py-2 pr-3 font-medium">Provider</th>
                  <th className="py-2 pr-3 font-medium">Account</th>
                  <th className="py-2 pr-3 font-medium">Mode</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 pr-3 font-medium">API Key</th>
                  <th className="py-2 pr-3 text-right font-medium">Balance</th>
                  <th className="py-2 pr-3 text-right font-medium">Equity</th>
                  <th className="py-2 pr-3 text-right font-medium">Unrealized PnL</th>
                  <th className="py-2 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const status = statusMeta(row.status, vaultLocked);
                  const testResult = testResults[row.key];

                  return (
                    <tr
                      key={row.key}
                      className="border-b border-[var(--border)]/60 last:border-b-0"
                    >
                      <td className="py-3 pr-3">
                        <Chip color="accent">{row.providerId}</Chip>
                      </td>
                      <td className="py-3 pr-3">
                        <div className="font-semibold">{row.label}</div>
                        <div className="text-[11px] text-[var(--muted)]">
                          {row.accountId}
                        </div>
                      </td>
                      <td className="py-3 pr-3">
                        <Chip color={modeBadgeColor(row.tradeMode)}>
                          {row.tradeMode.toUpperCase()}
                        </Chip>
                      </td>
                      <td className="py-3 pr-3">
                        <div className="flex flex-col gap-1">
                          <Chip color={status.color}>{status.label}</Chip>
                          {testResult && (
                            <span
                              className={`text-[11px] font-medium ${
                                testResult.ok ? 'text-emerald-500' : 'text-rose-500'
                              }`}
                            >
                              {testResult.ok
                                ? `Tested OK (${testResult.latencyMs}ms)`
                                : formatTestDetail(testResult.detail)}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 pr-3 font-mono text-[11px] text-[var(--muted)]">
                        {row.apiKeyPreview}
                      </td>
                      <td className="py-3 pr-3 text-right font-medium">
                        {row.balance !== null
                          ? formatMoney(row.balance, row.currency)
                          : '—'}
                      </td>
                      <td className="py-3 pr-3 text-right font-medium">
                        {row.equity !== null
                          ? formatMoney(row.equity, row.currency)
                          : '—'}
                      </td>
                      <td
                        className={`py-3 pr-3 text-right font-medium ${
                          row.unrealizedPnl === null
                            ? 'text-[var(--muted)]'
                            : row.unrealizedPnl >= 0
                              ? 'text-emerald-500'
                              : 'text-rose-500'
                        }`}
                      >
                        {row.unrealizedPnl !== null
                          ? formatSignedMoney(row.unrealizedPnl, row.currency)
                          : '—'}
                      </td>
                      <td className="py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {onInspectAccount && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              aria-label={`Holdings ${row.label}`}
                              onPress={() =>
                                onInspectAccount({
                                  providerId: row.providerId,
                                  accountId: row.accountId,
                                  label: row.label,
                                })
                              }
                            >
                              <span>Holdings</span>
                            </Button>
                          )}
                          {row.canManage ? (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                aria-label={`Test ${row.label}`}
                                isDisabled={testingKey === row.key || deletingKey === row.key}
                                onPress={() => void handleTest(row)}
                              >
                                <Activity size={13} />
                                <span>{testingKey === row.key ? 'Testing...' : 'Test'}</span>
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="danger-soft"
                                aria-label={`Delete ${row.label}`}
                                isDisabled={deletingKey === row.key || testingKey === row.key}
                                onPress={() => void handleDelete(row)}
                              >
                                <Trash2 size={13} />
                                <span>{deletingKey === row.key ? 'Deleting...' : 'Delete'}</span>
                              </Button>
                            </>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--muted)]">
                              <ShieldCheck size={12} />
                              Managed
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
