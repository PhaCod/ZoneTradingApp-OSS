import {
  GitCompareArrows,
  Layers,
  LogIn,
  Plus,
  RefreshCw,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { navigate } from '../../shared/navigation/navigation.ts';
import {
  Alert,
  Button,
  Chip,
  Input,
  Modal,
  Select,
  TextArea,
} from '../../shared/ui/index.ts';
import type { SelectOption } from '../../shared/ui/index.ts';
import { useSession } from '../auth/session.ts';
import {
  createStrategy,
  formatApiErrorMessage,
  getStrategyDetail,
  listStrategies,
  listStrategyBacktests,
  listStrategyOrders,
  subscribeStrategyEvents,
  type StrategyRealtimeConnectionState,
} from './api.ts';
import { StrategyComparePanel } from './StrategyComparePanel.tsx';
import { StrategyDetailPanel } from './StrategyDetailPanel.tsx';
import { StrategyListPanel, type StrategyListFilters } from './StrategyListPanel.tsx';
import type {
  BacktestRun,
  StrategyDetail,
  StrategyOrder,
  StrategyRecord,
  StrategyWsEvent,
} from './types.ts';

const NEW_STRATEGY_TF_OPTIONS: SelectOption[] = [
  { value: '5m', label: '5m' },
  { value: '15m', label: '15m' },
  { value: '1h', label: '1h' },
  { value: '4h', label: '4h' },
  { value: '1d', label: '1d' },
];

const NEW_STRATEGY_ENGINE_OPTIONS: SelectOption[] = [
  { value: 'pine', label: 'Pine Script v6' },
  { value: 'python_sdk', label: 'Python SDK' },
];

const DEFAULT_PINE_TEMPLATE = `//@version=6
strategy("New Momentum Strategy", overlay=true)
fast = ta.ema(close, 12)
slow = ta.ema(close, 26)
if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long")`;

interface StrategiesPageProps {
  onReady?: () => void;
}

export function StrategiesPage({ onReady }: StrategiesPageProps) {
  const session = useSession();

  const [strategies, setStrategies] = useState<StrategyRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<StrategyDetail | null>(null);
  const [backtests, setBacktests] = useState<BacktestRun[]>([]);
  const [orders, setOrders] = useState<StrategyOrder[]>([]);

  const [filters, setFilters] = useState<StrategyListFilters>({
    source: 'all',
    status: 'all',
    market: 'all',
    query: '',
  });

  const [loadingList, setLoadingList] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [wsState, setWsState] = useState<StrategyRealtimeConnectionState>('disconnected');
  const [refreshTick, setRefreshTick] = useState(0);

  // Side-by-side compare state
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareIds, setCompareIds] = useState<string[]>([]);

  // New Strategy modal state
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newSymbol, setNewSymbol] = useState('binance:BTCUSDT');
  const [newTimeframe, setNewTimeframe] = useState('1h');
  const [newEngine, setNewEngine] = useState('pine');
  const [newSourceCode, setNewSourceCode] = useState(DEFAULT_PINE_TEMPLATE);
  const [creatingStrategy, setCreatingStrategy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    onReady?.();
  }, [onReady]);

  const triggerRefresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  // Load strategy list
  useEffect(() => {
    if (!session) {
      return;
    }
    let active = true;
    const load = async () => {
      setLoadingList(true);
      setErrorMessage(null);
      try {
        const res = await listStrategies({ limit: 100 });
        if (!active) {
          return;
        }
        setStrategies(res.strategies);
        setSelectedId((prev) => {
          if (prev && res.strategies.some((s) => s.id === prev)) {
            return prev;
          }

          return res.strategies[0]?.id ?? null;
        });
      } catch (err) {
        if (!active) {
          return;
        }
        setErrorMessage(
          formatApiErrorMessage(err, 'Không thể tải danh sách thuật toán.'),
        );
      } finally {
        if (active) {
          setLoadingList(false);
        }
      }
    };
    void load();

    return () => {
      active = false;
    };
  }, [session, refreshTick]);

  // Load selected strategy detail, backtests (up to 100), and orders
  useEffect(() => {
    if (!session || !selectedId) {
      return;
    }
    let active = true;
    const loadDetail = async () => {
      setLoadingDetail(true);
      try {
        const [d, bt, ord] = await Promise.all([
          getStrategyDetail(selectedId),
          listStrategyBacktests(selectedId, 100),
          listStrategyOrders(selectedId, { limit: 200 }),
        ]);
        if (!active) {
          return;
        }
        setDetail(d);
        setBacktests(bt.backtests);
        setOrders(ord.orders);
      } catch (err) {
        if (!active) {
          return;
        }
        setErrorMessage(
          formatApiErrorMessage(err, 'Không thể tải chi tiết thuật toán.'),
        );
      } finally {
        if (active) {
          setLoadingDetail(false);
        }
      }
    };
    void loadDetail();

    return () => {
      active = false;
    };
  }, [session, selectedId, refreshTick]);

  const effectiveDetail = session && selectedId && detail?.id === selectedId ? detail : null;
  const effectiveBacktests = session && selectedId ? backtests : [];
  const effectiveOrders = session && selectedId ? orders : [];

  // Realtime WS subscription with graceful fallback polling (no localStorage token)
  useEffect(() => {
    if (!session) {
      return;
    }
    const handleEvent = (event: StrategyWsEvent) => {
      if (
        event.type === 'strategy_updated' ||
        event.type === 'backtest_completed' ||
        event.type === 'strategy_order_updated'
      ) {
        triggerRefresh();
      }
    };

    const sub = subscribeStrategyEvents({
      onEvent: handleEvent,
      onFallbackPoll: triggerRefresh,
      onStateChange: setWsState,
    });

    return () => {
      sub.close();
    };
  }, [session, triggerRefresh]);

  const handleStrategyMutated = useCallback((updated: StrategyRecord) => {
    setStrategies((prev) =>
      prev.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)),
    );
    setDetail((prev) => (prev && prev.id === updated.id ? { ...prev, ...updated } : prev));
  }, []);

  const handleStrategyCreated = useCallback(
    (created: StrategyRecord) => {
      setStrategies((prev) => [
        created,
        ...prev.filter((item) => item.id !== created.id),
      ]);
      setSelectedId(created.id);
      triggerRefresh();
    },
    [triggerRefresh],
  );

  const handleToggleCompareId = useCallback((strategyId: string) => {
    setCompareIds((prev) => {
      if (prev.includes(strategyId)) {
        return prev.filter((id) => id !== strategyId);
      }
      if (prev.length >= 3) {
        return prev;
      }

      return [...prev, strategyId];
    });
  }, []);

  const handleOpenCompare = useCallback(() => {
    setCompareOpen((prev) => {
      const next = !prev;
      if (next && compareIds.length === 0 && strategies.length >= 2) {
        setCompareIds(strategies.slice(0, 2).map((s) => s.id));
      }

      return next;
    });
  }, [compareIds.length, strategies]);

  const handleCreateStrategySubmit = async () => {
    const trimmedName = newName.trim();
    const trimmedSymbol = newSymbol.trim();
    if (!trimmedName || !trimmedSymbol) {
      setCreateError('Vui lòng nhập đầy đủ tên thuật toán và symbol.');

      return;
    }
    setCreatingStrategy(true);
    setCreateError(null);
    try {
      const created = await createStrategy({
        name: trimmedName,
        symbol: trimmedSymbol,
        timeframe: newTimeframe,
        engine: newEngine,
        lifecycleStatus: 'draft',
        sourceCode: newSourceCode,
      });
      setCreateModalOpen(false);
      setNewName('');
      handleStrategyCreated(created);
    } catch (err) {
      setCreateError(formatApiErrorMessage(err, 'Không thể tạo thuật toán mới.'));
    } finally {
      setCreatingStrategy(false);
    }
  };

  return (
    <div className="flex min-h-full flex-col bg-[var(--background)] text-[var(--foreground)]">
      <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface)]/95 px-4 py-2.5 backdrop-blur">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Layers size={16} aria-hidden="true" />
            <h1 className="text-sm font-semibold">Strategy & Algo Dashboard</h1>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {session && (
            <>
              <Button
                size="sm"
                variant="primary"
                onPress={() => {
                  setCreateError(null);
                  setCreateModalOpen(true);
                }}
              >
                <Plus size={13} aria-hidden="true" />
                <span>New Strategy</span>
              </Button>
              <Button
                size="sm"
                variant={compareOpen ? 'primary' : 'secondary'}
                onPress={handleOpenCompare}
              >
                <GitCompareArrows size={13} aria-hidden="true" />
                <span>Compare ({compareIds.length})</span>
              </Button>
            </>
          )}
          <Chip color={wsState === 'connected' ? 'success' : 'default'}>
            <span className="inline-flex items-center gap-1">
              {wsState === 'connected' ? (
                <Wifi size={12} aria-hidden="true" />
              ) : (
                <WifiOff size={12} aria-hidden="true" />
              )}
              <span>
                {wsState === 'connected'
                  ? 'Realtime WS'
                  : wsState === 'fallback_polling'
                    ? 'Auto-Sync'
                    : 'Offline'}
              </span>
            </span>
          </Chip>
          <Button
            size="sm"
            variant="secondary"
            onPress={triggerRefresh}
          >
            <RefreshCw size={13} aria-hidden="true" />
            <span>Làm mới</span>
          </Button>
        </div>
      </div>

      <main className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col gap-4 p-4">
        {!session ? (
          <Alert
            status="warning"
            title="Cần đăng nhập để xem Strategy Dashboard"
            action={{
              label: 'Về Chart để đăng nhập',
              onPress: () => navigate('/chart'),
            }}
          >
            <span className="inline-flex items-center gap-1.5">
              <LogIn size={14} aria-hidden="true" />
              <span>Đăng nhập tài khoản ZoneTrading để đồng bộ thuật toán từ Codex, Claude & AI Agent.</span>
            </span>
          </Alert>
        ) : (
          <>
            {errorMessage && (
              <Alert
                status="danger"
                title="Lỗi đồng bộ dữ liệu"
                onDismiss={() => setErrorMessage(null)}
              >
                {errorMessage}
              </Alert>
            )}

            {compareOpen && (
              <StrategyComparePanel
                strategies={strategies}
                selectedIds={compareIds}
                onToggleId={handleToggleCompareId}
                onClose={() => setCompareOpen(false)}
              />
            )}

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="lg:col-span-5 xl:col-span-4">
                <StrategyListPanel
                  strategies={strategies}
                  selectedId={selectedId}
                  filters={filters}
                  onFiltersChange={setFilters}
                  onSelect={setSelectedId}
                  loading={loadingList}
                />
              </div>
              <div className="lg:col-span-7 xl:col-span-8">
                <StrategyDetailPanel
                  key={effectiveDetail?.id ?? 'none'}
                  detail={effectiveDetail}
                  backtests={effectiveBacktests}
                  orders={effectiveOrders}
                  loading={loadingDetail}
                  onStrategyMutated={handleStrategyMutated}
                  onRefreshRequested={triggerRefresh}
                  onStrategyCreated={handleStrategyCreated}
                  onOpenNewStrategy={() => {
                    setCreateError(null);
                    setCreateModalOpen(true);
                  }}
                />
              </div>
            </div>

            <Modal
              hideTrigger
              label="New Strategy"
              isOpen={createModalOpen}
              onOpenChange={setCreateModalOpen}
              title="Tạo Thuật toán mới (New Strategy)"
              closeLabel="Đóng"
              footer={
                <div className="flex items-center justify-end gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onPress={() => setCreateModalOpen(false)}
                  >
                    Hủy
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    isDisabled={creatingStrategy}
                    onPress={() => void handleCreateStrategySubmit()}
                  >
                    {creatingStrategy ? 'Đang tạo...' : 'Tạo thuật toán'}
                  </Button>
                </div>
              }
            >
              <div className="flex flex-col gap-3">
                {createError && (
                  <Alert
                    status="danger"
                    title="Lỗi tạo thuật toán"
                    onDismiss={() => setCreateError(null)}
                  >
                    {createError}
                  </Alert>
                )}
                <Input
                  label="Tên thuật toán"
                  value={newName}
                  onChange={setNewName}
                  placeholder="VD: BTC Breakout Alpha"
                />
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <Input
                    label="Symbol"
                    value={newSymbol}
                    onChange={setNewSymbol}
                    placeholder="binance:BTCUSDT"
                  />
                  <Select
                    label="Timeframe"
                    value={newTimeframe}
                    options={NEW_STRATEGY_TF_OPTIONS}
                    onChange={setNewTimeframe}
                  />
                  <Select
                    label="Engine"
                    value={newEngine}
                    options={NEW_STRATEGY_ENGINE_OPTIONS}
                    onChange={setNewEngine}
                  />
                </div>
                <TextArea
                  label="Mã nguồn khởi tạo"
                  value={newSourceCode}
                  onChange={setNewSourceCode}
                  inputProps={{ rows: 7 }}
                />
              </div>
            </Modal>
          </>
        )}
      </main>
    </div>
  );
}
