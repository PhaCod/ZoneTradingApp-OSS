import { Database, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import {
  Alert,
  Button,
  Card,
  Chip,
  Input,
  Spinner,
  Switch,
} from '../../shared/ui/index.ts';
import {
  deleteMarketCacheEntry,
  getMarketCacheIndex,
  syncMarketCache,
  type MarketCacheEntry,
  type MarketCacheIndexResponse,
} from './api.ts';

function formatSymbolId(entry: MarketCacheEntry): string {
  return entry.symbol.includes(':')
    ? entry.symbol
    : `${entry.source}:${entry.symbol}`;
}

export function MarketCacheManagerPanel() {
  const [data, setData] = useState<MarketCacheIndexResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [newSymbolId, setNewSymbolId] = useState('binance:BTCUSDT');
  const [newTimeframe, setNewTimeframe] = useState('1h');

  const loadIndex = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getMarketCacheIndex();
      setData(res);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load local market cache index.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;

    const init = async () => {
      await Promise.resolve();
      if (active) {
        await loadIndex();
      }
    };

    void init();

    return () => {
      active = false;
    };
  }, [loadIndex]);

  const handleSyncNow = async (symbolId: string, timeframe: string) => {
    const key = `${symbolId}:${timeframe}`;
    setBusyKey(key);
    setError(null);
    setNotice(null);
    try {
      await syncMarketCache({
        symbolId,
        timeframe,
        syncNow: true,
      });
      setNotice(`Synced ${symbolId} (${timeframe}).`);
      await loadIndex();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to sync ${symbolId}.`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleAutoSync = async (
    entry: MarketCacheEntry,
    nextEnabled: boolean,
  ) => {
    const symbolId = formatSymbolId(entry);
    const key = `${symbolId}:${entry.timeframe}`;
    setBusyKey(key);
    setError(null);
    try {
      await syncMarketCache({
        symbolId,
        timeframe: entry.timeframe,
        autoSyncEnabled: nextEnabled,
      });
      await loadIndex();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Failed to update auto-sync for ${symbolId}.`,
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (entry: MarketCacheEntry) => {
    const symbolId = formatSymbolId(entry);
    const key = `${symbolId}:${entry.timeframe}`;
    setBusyKey(key);
    setError(null);
    setNotice(null);
    try {
      await deleteMarketCacheEntry(symbolId, entry.timeframe);
      setNotice(`Deleted cache for ${symbolId} (${entry.timeframe}).`);
      await loadIndex();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : `Failed to delete cache for ${symbolId}.`,
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddAndSync = async () => {
    const cleanSymbol = newSymbolId.trim();
    const cleanTf = newTimeframe.trim() || '1h';
    if (!cleanSymbol) {
      setError('Enter a canonical symbol ID (e.g. binance:BTCUSDT).');

      return;
    }
    setBusyKey('__add__');
    setError(null);
    setNotice(null);
    try {
      await syncMarketCache({
        symbolId: cleanSymbol,
        timeframe: cleanTf,
        autoSyncEnabled: true,
        syncNow: true,
      });
      setNotice(`Enabled auto-sync & synced ${cleanSymbol} (${cleanTf}).`);
      await loadIndex();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to sync ${cleanSymbol}.`);
    } finally {
      setBusyKey(null);
    }
  };

  const entries = data?.entries ?? [];

  return (
    <div
      className="flex flex-col gap-4"
      data-testid="market-cache-manager-panel"
    >
      <Card
        title="Local Market Data Cache Manager"
        description="Manage SQLite/local OHLCV cache entries, background auto-sync flags, and backfill queue via /api/market/cache/*."
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Chip color={data?.enabled ? 'success' : 'warning'}>
              {data?.enabled ? 'Cache Enabled' : 'Cache Disabled'}
            </Chip>
            <Chip color="default">
              {entries.length} series
            </Chip>
            <Chip color="default">
              {data?.pendingBackfills ?? 0} pending backfills
            </Chip>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            isDisabled={loading}
            onPress={() => void loadIndex()}
          >
            <RefreshCw size={14} />
            <span>{loading ? 'Refreshing…' : 'Refresh'}</span>
          </Button>
        </div>

        <div className="mt-4 grid grid-cols-1 items-end gap-3 sm:grid-cols-4">
          <div className="sm:col-span-2">
            <Input
              label="Canonical Symbol ID"
              value={newSymbolId}
              onChange={setNewSymbolId}
              placeholder="binance:BTCUSDT"
            />
          </div>
          <Input
            label="Timeframe"
            value={newTimeframe}
            onChange={setNewTimeframe}
            placeholder="1h"
          />
          <Button
            type="button"
            variant="primary"
            isDisabled={busyKey === '__add__'}
            onPress={() => void handleAddAndSync()}
          >
            <Database size={14} />
            <span>{busyKey === '__add__' ? 'Syncing…' : 'Add & Sync'}</span>
          </Button>
        </div>
      </Card>

      {error && (
        <Alert
          status="danger"
          title="Market Cache Error"
          onDismiss={() => setError(null)}
        >
          {error}
        </Alert>
      )}
      {notice && (
        <Alert
          status="success"
          title="Market Cache Updated"
          onDismiss={() => setNotice(null)}
        >
          {notice}
        </Alert>
      )}

      <Card
        title="Cached Series"
        description="Toggle auto-sync, run manual sync, or clear individual symbol/timeframe caches."
      >
        {loading && !data ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--muted)]">
            <Spinner />
            <span>Loading local cache index…</span>
          </div>
        ) : entries.length === 0 ? (
          <p className="py-6 text-center text-xs text-[var(--muted)]">
            No cached market data series yet. Use &ldquo;Add &amp; Sync&rdquo; above or load a chart.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border)] text-[var(--muted)]">
                  <th className="py-2 pr-3 font-medium">Symbol</th>
                  <th className="py-2 pr-3 font-medium">TF</th>
                  <th className="py-2 pr-3 font-medium">Bars</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 pr-3 font-medium">Auto-Sync</th>
                  <th className="py-2 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => {
                  const symbolId = formatSymbolId(entry);
                  const rowKey = `${symbolId}:${entry.timeframe}`;
                  const isBusy = busyKey === rowKey;
                  const autoSync = Boolean(
                    entry.autoSyncEnabled ?? entry.auto_sync_enabled ?? false,
                  );
                  const barCount = entry.barCount ?? entry.bar_count ?? 0;

                  return (
                    <tr
                      key={rowKey}
                      className="border-b border-[var(--border)]/60 last:border-b-0"
                    >
                      <td className="py-2.5 pr-3 font-mono font-medium">{symbolId}</td>
                      <td className="py-2.5 pr-3 font-mono">{entry.timeframe}</td>
                      <td className="py-2.5 pr-3 font-mono">{barCount}</td>
                      <td className="py-2.5 pr-3">
                        <Chip color="default">
                          {entry.status ?? 'cached'}
                        </Chip>
                      </td>
                      <td className="py-2.5 pr-3">
                        <Switch
                          label={`Auto-sync ${symbolId} ${entry.timeframe}`}
                          labelHidden
                          checked={autoSync}
                          isDisabled={isBusy}
                          onChange={(checked) => void handleToggleAutoSync(entry, checked)}
                        />
                      </td>
                      <td className="py-2.5 text-right">
                        <div className="inline-flex items-center gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            isDisabled={isBusy}
                            onPress={() => void handleSyncNow(symbolId, entry.timeframe)}
                          >
                            <RefreshCw size={12} />
                            <span>Sync</span>
                          </Button>
                          <Button
                            type="button"
                            variant="danger"
                            size="sm"
                            isDisabled={isBusy}
                            onPress={() => void handleDelete(entry)}
                          >
                            <Trash2 size={12} />
                            <span>Delete</span>
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
