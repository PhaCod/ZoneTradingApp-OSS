import {
  Activity,
  OctagonAlert,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Square,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import {
  Alert,
  Button,
  Chip,
  Input,
  Select,
} from '../../shared/ui/index.ts';
import type { SelectOption } from '../../shared/ui/index.ts';
import {
  formatApiErrorMessage,
  haltRuntimeDeployment,
  listRuntimeDeployments,
  resetRuntimeCircuitBreaker,
  startRuntimeDeployment,
  stopRuntimeDeployment,
} from './api.ts';
import { formatNum, runtimeStatusColor } from './helpers.ts';
import type {
  RuntimeDeployment,
  RuntimeSignalEvent,
  StrategyDetail,
  StrategyOrder,
} from './types.ts';

interface StrategyRuntimeControlsProps {
  detail: StrategyDetail;
  latestVersionId?: string;
  orders: StrategyOrder[];
}

const RUNTIME_MODE_OPTIONS: SelectOption[] = [
  { value: 'PAPER_FORWARD', label: 'PAPER_FORWARD (Mô phỏng thời gian thực)' },
  { value: 'LIVE_CONTROLLED', label: 'LIVE_CONTROLLED (Thực thi thật có kiểm soát)' },
];

export function StrategyRuntimeControls({
  detail,
  latestVersionId,
  orders,
}: StrategyRuntimeControlsProps) {
  const [deployments, setDeployments] = useState<RuntimeDeployment[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deployMode, setDeployMode] = useState<'PAPER_FORWARD' | 'LIVE_CONTROLLED'>(
    'PAPER_FORWARD',
  );
  const [accountKey, setAccountKey] = useState('paper:default');
  const [feedback, setFeedback] = useState<{
    status: 'success' | 'warning' | 'danger';
    title: string;
    message: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      try {
        const res = await listRuntimeDeployments();
        if (!active) {
          return;
        }
        setDeployments(res.deployments ?? []);
      } catch (err) {
        if (!active) {
          return;
        }
        setFeedback({
          status: 'warning',
          title: 'Không thể tải danh sách AlgoRuntime',
          message: formatApiErrorMessage(err, 'Lỗi khi tải trạng thái AlgoRuntime.'),
        });
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };
    void load();

    return () => {
      active = false;
    };
  }, [detail.id, refreshTick]);

  const strategyDeployments = useMemo(
    () =>
      deployments.filter(
        (d) => !d.strategyId || d.strategyId === detail.id,
      ),
    [deployments, detail.id],
  );

  const signalFeed = useMemo<RuntimeSignalEvent[]>(() => {
    const events: RuntimeSignalEvent[] = [];
    for (const dep of strategyDeployments) {
      for (const blk of dep.blockedOrders ?? []) {
        events.push({
          ...blk,
          status: blk.status ?? 'BLOCKED',
        });
      }
      for (const sig of dep.recentSignals ?? []) {
        events.push(sig);
      }
    }
    for (const ord of orders.slice(0, 8)) {
      events.push({
        id: ord.id,
        symbol: ord.symbol,
        side: ord.side,
        status: ord.status === 'REJECTED' || ord.status === 'BLOCKED' ? 'BLOCKED' : 'DISPATCHED',
        reason: ord.signalReason ?? `${ord.side} ${ord.quantity} ${ord.symbol}`,
        timestamp: ord.createdAt,
      });
    }

    return events.slice(0, 15);
  }, [strategyDeployments, orders]);

  const handleStartDeployment = async () => {
    setBusyId('start');
    setFeedback(null);
    try {
      const res = await startRuntimeDeployment({
        mode: deployMode,
        accountKey: accountKey.trim() || 'paper:default',
        strategy: 'signal_passthrough',
        strategyId: detail.id,
        strategyVersionId: latestVersionId,
        expectedTradeMode: deployMode === 'PAPER_FORWARD' ? 'PAPER' : 'LIVE',
      });
      setDeployments((prev) => [
        res.deployment,
        ...prev.filter((d) => d.deploymentId !== res.deployment.deploymentId),
      ]);
      setFeedback({
        status: 'success',
        title: 'Đã khởi chạy AlgoRuntime Worker',
        message: `Deployment ${res.deployment.deploymentId} đang chạy ở chế độ ${res.deployment.mode}.`,
      });
    } catch (err) {
      setFeedback({
        status: 'danger',
        title: 'Không thể khởi chạy Worker',
        message: formatApiErrorMessage(err, 'Lỗi khởi chạy AlgoRuntime deployment.'),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleStop = async (deploymentId: string) => {
    setBusyId(deploymentId);
    setFeedback(null);
    try {
      const res = await stopRuntimeDeployment(deploymentId);
      setDeployments((prev) =>
        prev.map((d) => (d.deploymentId === deploymentId ? res.deployment : d)),
      );
      setFeedback({
        status: 'success',
        title: 'Đã dừng Worker',
        message: `Deployment ${deploymentId} đã chuyển sang STOPPED.`,
      });
    } catch (err) {
      setFeedback({
        status: 'warning',
        title: 'Dừng Worker thất bại',
        message: formatApiErrorMessage(err, 'Không thể dừng deployment.'),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleHalt = async (deploymentId: string) => {
    setBusyId(deploymentId);
    setFeedback(null);
    try {
      const res = await haltRuntimeDeployment(deploymentId, {
        reason: 'operator_emergency_halt',
        activateKillSwitch: false,
      });
      setDeployments((prev) =>
        prev.map((d) => (d.deploymentId === deploymentId ? res.deployment : d)),
      );
      setFeedback({
        status: 'danger',
        title: 'Đã Emergency Halt Worker',
        message: `Deployment ${deploymentId} đã bị ngắt khẩn cấp (HALTED).`,
      });
    } catch (err) {
      setFeedback({
        status: 'warning',
        title: 'Emergency Halt thất bại',
        message: formatApiErrorMessage(err, 'Không thể halt deployment.'),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleResetBreaker = async (deploymentId: string) => {
    setBusyId(deploymentId);
    setFeedback(null);
    try {
      const res = await resetRuntimeCircuitBreaker(deploymentId);
      setDeployments((prev) =>
        prev.map((d) => (d.deploymentId === deploymentId ? res.deployment : d)),
      );
      setFeedback({
        status: 'success',
        title: 'Đã reset Circuit Breaker',
        message: `Deployment ${deploymentId} đã được khôi phục trạng thái.`,
      });
    } catch (err) {
      setFeedback({
        status: 'warning',
        title: 'Reset Circuit Breaker thất bại',
        message: formatApiErrorMessage(err, 'Không thể reset circuit breaker.'),
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-[var(--border)] p-4"
      data-testid="strategy-runtime-controls"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--foreground)]">
          <Activity size={14} aria-hidden="true" />
          <span>AlgoRuntime Live Worker Controls</span>
        </div>
        <Button
          size="sm"
          variant="ghost"
          isDisabled={loading}
          onPress={() => setRefreshTick((t) => t + 1)}
        >
          <RefreshCw size={13} aria-hidden="true" />
          <span>Đồng bộ Worker</span>
        </Button>
      </div>

      {feedback && (
        <Alert
          status={feedback.status}
          title={feedback.title}
          onDismiss={() => setFeedback(null)}
        >
          {feedback.message}
        </Alert>
      )}

      {/* Deploy new worker */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Select
          label="Chế độ Runtime"
          value={deployMode}
          options={RUNTIME_MODE_OPTIONS}
          onChange={(v) =>
            setDeployMode(v === 'LIVE_CONTROLLED' ? 'LIVE_CONTROLLED' : 'PAPER_FORWARD')
          }
        />
        <Input
          label="Account Key"
          value={accountKey}
          onChange={setAccountKey}
          placeholder="paper:default hoặc mt5:live-01"
        />
        <div className="flex items-end">
          <Button
            size="sm"
            variant="primary"
            isDisabled={busyId !== null}
            onPress={() => void handleStartDeployment()}
          >
            <Play size={14} aria-hidden="true" />
            <span>Deploy Worker</span>
          </Button>
        </div>
      </div>

      {/* Active Deployments */}
      {strategyDeployments.length === 0 ? (
        <div className="rounded-md border border-dashed border-[var(--border)] p-3 text-center text-xs text-[var(--muted)]">
          Chưa có AlgoRuntime worker nào đang chạy cho thuật toán này.
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {strategyDeployments.map((dep) => {
            const cb = dep.circuitBreaker;
            const isHalted =
              String(dep.status).toUpperCase() === 'HALTED' || Boolean(cb?.halted);
            const isStopped = String(dep.status).toUpperCase() === 'STOPPED';

            return (
              <div
                key={dep.deploymentId}
                className="flex flex-col gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)]/50 p-3 text-xs"
                data-testid={`runtime-deployment-${dep.deploymentId}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold">{dep.deploymentId}</span>
                    <Chip color={runtimeStatusColor(dep.status)}>{dep.status}</Chip>
                    <Chip color={dep.mode === 'LIVE_CONTROLLED' ? 'danger' : 'accent'}>
                      {dep.mode}
                    </Chip>
                    <span className="text-[11px] text-[var(--muted)]">
                      Account: {dep.accountKey}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {!isStopped && (
                      <Button
                        size="sm"
                        variant="secondary"
                        isDisabled={busyId !== null}
                        onPress={() => void handleStop(dep.deploymentId)}
                      >
                        <Square size={12} aria-hidden="true" />
                        <span>Stop Worker</span>
                      </Button>
                    )}
                    {!isHalted && !isStopped && (
                      <Button
                        size="sm"
                        variant="danger"
                        isDisabled={busyId !== null}
                        onPress={() => void handleHalt(dep.deploymentId)}
                      >
                        <OctagonAlert size={12} aria-hidden="true" />
                        <span>Halt</span>
                      </Button>
                    )}
                    {isHalted && (
                      <Button
                        size="sm"
                        variant="secondary"
                        isDisabled={busyId !== null}
                        onPress={() => void handleResetBreaker(dep.deploymentId)}
                      >
                        <RotateCcw size={12} aria-hidden="true" />
                        <span>Reset Breaker</span>
                      </Button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                  <div>
                    <div className="text-[11px] text-[var(--muted)]">Ticks</div>
                    <div className="font-semibold">{dep.ticksProcessed}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--muted)]">Dispatched</div>
                    <div className="font-semibold text-emerald-400">
                      {dep.ordersDispatched}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--muted)]">Blocked</div>
                    <div className="font-semibold text-amber-400">
                      {dep.blockedOrdersCount}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--muted)]">
                      Consecutive Errors
                    </div>
                    <div
                      className={`font-semibold ${
                        (cb?.consecutiveErrors ?? 0) > 0 ? 'text-red-400' : ''
                      }`}
                    >
                      {cb?.consecutiveErrors ?? 0} / {cb?.maxConsecutiveErrors ?? 3}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--muted)]">Feed Age</div>
                    <div className="font-semibold">
                      {formatNum(cb?.feedAgeSec, 1)}s
                    </div>
                  </div>
                </div>

                {isHalted && (cb?.haltReason || cb?.haltCode) && (
                  <Alert
                    status="danger"
                    title={`Circuit Breaker Halt (${cb.haltCode || 'halted'})`}
                  >
                    <span className="inline-flex items-center gap-1.5 text-xs">
                      <ShieldAlert size={13} aria-hidden="true" />
                      <span>{cb.haltReason || 'Worker halted by safety guard.'}</span>
                    </span>
                  </Alert>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Live Signal / Rejection Feed */}
      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)]/40 p-3">
        <div className="mb-2 text-xs font-semibold text-[var(--foreground)]">
          Live Signal & Protection Rejection Feed
        </div>
        {signalFeed.length === 0 ? (
          <div className="text-xs text-[var(--muted)]">
            Chưa có tín hiệu hoặc cảnh báo chặn lệnh (NewsBlackout / StoplossGuard) gần đây.
          </div>
        ) : (
          <div
            className="flex max-h-44 flex-col gap-1.5 overflow-auto text-xs"
            data-testid="runtime-signal-feed"
          >
            {signalFeed.map((ev, idx) => {
              const isBlocked =
                String(ev.status || '').toUpperCase() === 'BLOCKED' ||
                Boolean(ev.guard) ||
                Boolean(ev.code && /block|guard|blackout|halt|limit|reject/i.test(ev.code));

              return (
                <div
                  key={ev.id ?? ev.clientOrderId ?? idx}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--border)]/60 px-2.5 py-1.5"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Chip color={isBlocked ? 'danger' : 'success'}>
                      {isBlocked ? 'BLOCKED' : 'DISPATCHED'}
                    </Chip>
                    {ev.guard && <Chip color="warning">{ev.guard}</Chip>}
                    {!ev.guard && ev.code && (
                      <Chip color="warning">{ev.code}</Chip>
                    )}
                    {ev.symbol && <span className="font-semibold">{ev.symbol}</span>}
                    {ev.side && <span>{ev.side}</span>}
                  </div>
                  <span className="text-[11px] text-[var(--muted)]">
                    {ev.message ?? ev.reason ?? '—'}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
