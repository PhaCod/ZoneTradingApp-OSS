import {
  Activity,
  ArrowRight,
  Bot,
  CandlestickChart,
  Code2,
  Copy,
  FlaskConical,
  History,
  OctagonAlert,
  Pause,
  Play,
  Plus,
  ShieldAlert,
  Square,
} from 'lucide-react';
import { useMemo, useState } from 'react';

import { ApiError } from '../../shared/api/http.ts';
import { navigate } from '../../shared/navigation/navigation.ts';
import {
  Alert,
  Button,
  Card,
  Chip,
  ConfirmationDialog,
  Input,
  NumberField,
  Select,
  Tabs,
} from '../../shared/ui/index.ts';
import type { SelectOption } from '../../shared/ui/index.ts';
import {
  createStrategy,
  formatApiErrorMessage,
  promoteStrategyLifecycle,
  rollbackStrategyVersion,
  triggerStrategyKillSwitch,
  updateStrategyLifecycle,
  updateStrategyRiskConfig,
} from './api.ts';
import {
  buildChartDeepLink,
  buildEquityAndDrawdownPaths,
  buildPerformanceComparison,
  computeSimpleLineDiff,
  executionModeColor,
  formatLifecycleLabel,
  formatMoney,
  formatNum,
  formatPct,
  lifecycleChipColor,
  normalizeExecutionMode,
  overfitRiskColor,
  resolveSourceBadge,
} from './helpers.ts';
import { StrategyBacktestRunnerModal } from './StrategyBacktestRunnerModal.tsx';
import { StrategyRuntimeControls } from './StrategyRuntimeControls.tsx';
import {
  LIFECYCLE_STAGES,
  type BacktestRun,
  type ExecutionMode,
  type StrategyDetail,
  type StrategyLifecycleStatus,
  type StrategyOrder,
  type StrategyRecord,
} from './types.ts';

interface StrategyDetailPanelProps {
  detail: StrategyDetail | null;
  backtests: BacktestRun[];
  orders: StrategyOrder[];
  loading: boolean;
  onStrategyMutated: (updated: StrategyRecord) => void;
  onRefreshRequested?: () => void;
  onStrategyCreated?: (created: StrategyRecord) => void;
  onOpenNewStrategy?: () => void;
}

const PROMOTE_STAGE_OPTIONS: SelectOption[] = [
  { value: 'validated', label: 'Validated (Đã kiểm tra cú pháp)' },
  { value: 'backtested', label: 'Backtested (Đã kiểm thử lịch sử)' },
  { value: 'paper_running', label: 'Paper Running (Chạy mô phỏng)' },
  { value: 'live_proposed', label: 'Live Proposed (Đề xuất chạy thật)' },
];

const ORDER_MODE_OPTIONS: SelectOption[] = [
  { value: 'ALL', label: 'Tất cả chế độ (REAL / DEMO / PAPER)' },
  { value: 'REAL', label: 'REAL (Tiền thật)' },
  { value: 'DEMO', label: 'DEMO' },
  { value: 'PAPER', label: 'PAPER' },
];

export function StrategyDetailPanel({
  detail,
  backtests,
  orders,
  loading,
  onStrategyMutated,
  onRefreshRequested,
  onStrategyCreated,
  onOpenNewStrategy,
}: StrategyDetailPanelProps) {
  const [activeTab, setActiveTab] = useState('overview');

  // Overview & Code version diff selectors (derived default if unset or stale)
  const [leftVersionId, setLeftVersionId] = useState<string>('');
  const [rightVersionId, setRightVersionId] = useState<string>('');
  const [promoteTarget, setPromoteTarget] = useState<string>(() => {
    const current = (detail?.lifecycleStatus || 'draft').toLowerCase();
    const idx = LIFECYCLE_STAGES.indexOf(current as (typeof LIFECYCLE_STAGES)[number]);
    if (idx >= 0 && idx < LIFECYCLE_STAGES.length - 1) {
      return LIFECYCLE_STAGES[idx + 1]!;
    }

    return 'live_proposed';
  });
  const [rollbackVersionId, setRollbackVersionId] = useState<string>('');
  const [overviewBusy, setOverviewBusy] = useState(false);
  const [overviewFeedback, setOverviewFeedback] = useState<{
    status: 'success' | 'warning' | 'danger';
    title: string;
    message: string;
  } | null>(null);

  // Backtest report selector + runner modal
  const [selectedBacktestId, setSelectedBacktestId] = useState<string>('');
  const [runnerModalOpen, setRunnerModalOpen] = useState(false);

  // Order mode filter
  const [orderModeFilter, setOrderModeFilter] = useState<string>('ALL');

  // Controls & Risk state (component keyed by detail.id in parent for clean reset)
  const [maxLot, setMaxLot] = useState<number>(() => detail?.riskConfig?.maxLot ?? 1.0);
  const [maxDailyLossPct, setMaxDailyLossPct] = useState<number>(
    () => detail?.riskConfig?.maxDailyLossPct ?? 3.0,
  );
  const [allowedSymbolsText, setAllowedSymbolsText] = useState<string>(() =>
    (detail?.riskConfig?.allowedSymbols ?? (detail?.symbol ? [detail.symbol] : [])).join(', '),
  );
  const [busyAction, setBusyAction] = useState(false);
  const [controlFeedback, setControlFeedback] = useState<{
    status: 'success' | 'warning' | 'danger';
    title: string;
    message: string;
  } | null>(null);
  const [killModalOpen, setKillModalOpen] = useState(false);

  const versions = useMemo(() => detail?.versions ?? [], [detail?.versions]);
  const resolvedLeftVersionId = useMemo(() => {
    if (leftVersionId && versions.some((v) => v.id === leftVersionId)) {
      return leftVersionId;
    }
    if (versions.length >= 2) {
      return versions[versions.length - 2]!.id;
    }

    return versions[0]?.id ?? '';
  }, [leftVersionId, versions]);

  const resolvedRightVersionId = useMemo(() => {
    if (rightVersionId && versions.some((v) => v.id === rightVersionId)) {
      return rightVersionId;
    }

    return versions[versions.length - 1]?.id ?? '';
  }, [rightVersionId, versions]);

  const resolvedBacktestId = useMemo(() => {
    if (selectedBacktestId && backtests.some((b) => b.id === selectedBacktestId)) {
      return selectedBacktestId;
    }

    return backtests[0]?.id ?? '';
  }, [selectedBacktestId, backtests]);

  const versionOptions: SelectOption[] = useMemo(
    () =>
      versions.map((v) => ({
        value: v.id,
        label: `v${v.versionNumber}${v.notes ? ` — ${v.notes}` : ''}`,
      })),
    [versions],
  );

  const leftVersion = useMemo(
    () => versions.find((v) => v.id === resolvedLeftVersionId),
    [versions, resolvedLeftVersionId],
  );
  const rightVersion = useMemo(
    () => versions.find((v) => v.id === resolvedRightVersionId),
    [versions, resolvedRightVersionId],
  );

  const diffLines = useMemo(() => {
    if (!leftVersion || !rightVersion || leftVersion.id === rightVersion.id) {
      return [];
    }

    return computeSimpleLineDiff(leftVersion.sourceCode, rightVersion.sourceCode);
  }, [leftVersion, rightVersion]);

  const activeBacktest = useMemo(
    () => backtests.find((b) => b.id === resolvedBacktestId) ?? backtests[0] ?? null,
    [backtests, resolvedBacktestId],
  );
  const backtestTrades = Array.isArray(activeBacktest?.trades) ? activeBacktest.trades : [];

  const backtestOptions: SelectOption[] = useMemo(
    () =>
      backtests.map((bt, idx) => ({
        value: bt.id,
        label: `#${backtests.length - idx} • ${bt.mode} • ${bt.symbolOrBasket} (${bt.timeframe})`,
      })),
    [backtests],
  );

  const filteredOrders = useMemo(() => {
    if (orderModeFilter === 'ALL') {
      return orders;
    }

    return orders.filter(
      (o) => normalizeExecutionMode(o.executionMode) === (orderModeFilter as ExecutionMode),
    );
  }, [orders, orderModeFilter]);

  const comparisonRows = useMemo(
    () => buildPerformanceComparison(activeBacktest ?? detail?.latestBacktest, orders),
    [activeBacktest, detail?.latestBacktest, orders],
  );

  const chartSvg = useMemo(
    () => buildEquityAndDrawdownPaths(activeBacktest?.equityCurve ?? []),
    [activeBacktest?.equityCurve],
  );

  if (loading && !detail) {
    return (
      <Card title="Chi tiết Thuật toán">
        <div className="py-12 text-center text-xs text-[var(--muted)]">
          Đang tải chi tiết thuật toán...
        </div>
      </Card>
    );
  }

  if (!detail) {
    return (
      <Card title="Chi tiết Thuật toán">
        <div className="py-12 text-center text-xs text-[var(--muted)]">
          Chọn một thuật toán bên trái để xem mã nguồn, báo cáo backtest, lịch sử lệnh và bảng điều khiển.
        </div>
      </Card>
    );
  }

  const sourceMeta = resolveSourceBadge(detail);
  const latestVersion =
    detail.versions && detail.versions.length > 0
      ? detail.versions[detail.versions.length - 1]
      : null;
  const activeCode = latestVersion?.sourceCode ?? detail.sourceCode ?? '// No source code';
  const activeParams = latestVersion?.params ?? detail.params ?? {};

  const handleLifecycleChange = async (nextStatus: StrategyLifecycleStatus) => {
    setBusyAction(true);
    setControlFeedback(null);
    try {
      const updated = await updateStrategyLifecycle(detail.id, nextStatus);
      onStrategyMutated(updated);
      setControlFeedback({
        status: 'success',
        title: 'Đã cập nhật trạng thái',
        message: `Thuật toán ${detail.name} chuyển sang ${formatLifecycleLabel(nextStatus)}.`,
      });
    } catch (error) {
      setControlFeedback({
        status: 'warning',
        title: 'Không thể cập nhật trạng thái',
        message: formatApiErrorMessage(error, 'Lỗi khi cập nhật trạng thái thuật toán.'),
      });
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveRisk = async () => {
    setBusyAction(true);
    setControlFeedback(null);
    try {
      const allowedSymbols = allowedSymbolsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const updated = await updateStrategyRiskConfig(detail.id, {
        maxLot,
        maxDailyLossPct,
        allowedSymbols,
      });
      onStrategyMutated(updated);
      setControlFeedback({
        status: 'success',
        title: 'Đã lưu giới hạn rủi ro',
        message: `Max Lot=${maxLot}, Max Daily Loss=${maxDailyLossPct}%, Symbols=${allowedSymbols.join(', ') || 'ALL'}.`,
      });
    } catch (error) {
      setControlFeedback({
        status: 'warning',
        title: 'Lưu giới hạn rủi ro thất bại',
        message: formatApiErrorMessage(error, 'Lỗi khi lưu cấu hình rủi ro.'),
      });
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmKillSwitch = async () => {
    setBusyAction(true);
    setControlFeedback(null);
    try {
      const res = await triggerStrategyKillSwitch(detail.id);
      onStrategyMutated({ ...detail, lifecycleStatus: 'stopped' });
      setControlFeedback({
        status: res.status === 'stopped_via_fallback' ? 'warning' : 'danger',
        title: 'Kill Switch đã kích hoạt',
        message:
          res.status === 'stopped_via_fallback'
            ? 'Đã dừng thuật toán qua chế độ tương thích (endpoint đóng vị thế tự động sẽ kích hoạt ở Issue #40).'
            : `Đã dừng thuật toán ${detail.name} và gửi lệnh đóng ${res.closedPositions ?? 0} vị thế liên quan.`,
      });
    } catch (error) {
      setControlFeedback({
        status: 'warning',
        title: 'Kill Switch gặp lỗi',
        message: formatApiErrorMessage(error, 'Không thể kích hoạt Kill Switch.'),
      });
    } finally {
      setBusyAction(false);
      setKillModalOpen(false);
    }
  };

  const resolvedRollbackVersionId =
    rollbackVersionId && versions.some((v) => v.id === rollbackVersionId)
      ? rollbackVersionId
      : versions[0]?.id ?? '';

  const handlePromoteStage = async () => {
    setOverviewBusy(true);
    setOverviewFeedback(null);
    try {
      const updated = await promoteStrategyLifecycle(detail.id, promoteTarget);
      onStrategyMutated(updated);
      setOverviewFeedback({
        status: 'success',
        title: 'Promote vòng đời thành công',
        message: `Thuật toán ${detail.name} đã chuyển sang giai đoạn ${formatLifecycleLabel(updated.lifecycleStatus)}.`,
      });
      onRefreshRequested?.();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setOverviewFeedback({
          status: 'warning',
          title: 'Chưa đủ điều kiện chuyển giai đoạn (409)',
          message:
            error.message ||
            `Không thể nhảy thẳng từ ${formatLifecycleLabel(detail.lifecycleStatus)} sang ${formatLifecycleLabel(promoteTarget)}. Hãy hoàn tất từng bước: draft → validated → backtested → paper_running → live_proposed.`,
        });
      } else {
        setOverviewFeedback({
          status: 'danger',
          title: 'Promote thất bại',
          message: formatApiErrorMessage(error, 'Không thể chuyển giai đoạn thuật toán.'),
        });
      }
    } finally {
      setOverviewBusy(false);
    }
  };

  const handleRollbackVersion = async () => {
    const targetVer = versions.find((v) => v.id === resolvedRollbackVersionId);
    if (!targetVer) {
      return;
    }
    setOverviewBusy(true);
    setOverviewFeedback(null);
    try {
      const created = await rollbackStrategyVersion(
        detail.id,
        targetVer.versionNumber,
        `Rollback to v${targetVer.versionNumber}`,
      );
      setOverviewFeedback({
        status: 'success',
        title: 'Rollback phiên bản thành công',
        message: `Đã tạo phiên bản mới v${created.versionNumber} từ v${targetVer.versionNumber} (giữ nguyên lịch sử kiểm toán).`,
      });
      onRefreshRequested?.();
    } catch (error) {
      setOverviewFeedback({
        status: 'danger',
        title: 'Rollback thất bại',
        message: formatApiErrorMessage(error, 'Không thể rollback phiên bản.'),
      });
    } finally {
      setOverviewBusy(false);
    }
  };

  const handleCloneStrategy = async () => {
    setOverviewBusy(true);
    setOverviewFeedback(null);
    try {
      const cloned = await createStrategy({
        name: `${detail.name} (Copy)`,
        symbol: detail.symbol,
        timeframe: detail.timeframe,
        engine: detail.sourceType === 'python' ? 'python_sdk' : 'pine',
        lifecycleStatus: 'draft',
        sourceCode: activeCode,
        params: activeParams,
        notes: `Cloned from ${detail.id}`,
      });
      setOverviewFeedback({
        status: 'success',
        title: 'Đã nhân bản thuật toán',
        message: `Đã tạo bản sao "${cloned.name}" ở trạng thái Draft.`,
      });
      onStrategyCreated?.(cloned);
    } catch (error) {
      setOverviewFeedback({
        status: 'danger',
        title: 'Nhân bản thất bại',
        message: formatApiErrorMessage(error, 'Không thể nhân bản thuật toán.'),
      });
    } finally {
      setOverviewBusy(false);
    }
  };

  const currentStageLower = (detail.lifecycleStatus || 'draft').toLowerCase();

  const overviewContent = (
    <div className="flex flex-col gap-4 pt-3">
      {overviewFeedback && (
        <Alert
          status={overviewFeedback.status}
          title={overviewFeedback.title}
          onDismiss={() => setOverviewFeedback(null)}
        >
          {overviewFeedback.message}
        </Alert>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Chip color={sourceMeta.color}>{sourceMeta.label}</Chip>
          <Chip color={lifecycleChipColor(detail.lifecycleStatus)}>
            {formatLifecycleLabel(detail.lifecycleStatus)}
          </Chip>
          <span className="text-xs text-[var(--muted)]">
            {detail.symbol} • {detail.timeframe} • {detail.versions.length} phiên bản
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onOpenNewStrategy && (
            <Button
              size="sm"
              variant="secondary"
              onPress={onOpenNewStrategy}
            >
              <Plus size={14} aria-hidden="true" />
              <span>New Strategy</span>
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            isDisabled={overviewBusy}
            onPress={() => void handleCloneStrategy()}
          >
            <Copy size={14} aria-hidden="true" />
            <span>Clone Strategy</span>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onPress={() =>
              navigate(
                buildChartDeepLink({
                  symbol: detail.symbol,
                  timeframe: detail.timeframe,
                  strategyId: detail.id,
                }),
              )
            }
          >
            <CandlestickChart size={14} aria-hidden="true" />
            <span>Mở trên Chart</span>
          </Button>
          <Button
            size="sm"
            variant="primary"
            onPress={() => navigate('/agent-console')}
          >
            <Bot size={14} aria-hidden="true" />
            <span>Auto-Fix với AI</span>
          </Button>
        </div>
      </div>

      {/* Lifecycle Stage Pipeline & Promote Gate */}
      <div
        className="rounded-lg border border-[var(--border)] bg-[var(--surface)]/50 p-3"
        data-testid="lifecycle-promote-panel"
      >
        <div className="mb-2 text-xs font-semibold text-[var(--foreground)]">
          Vòng đời phát hành (Lifecycle Promotion Gate)
        </div>
        <div className="mb-3 flex flex-wrap items-center gap-1.5 text-[11px]">
          {LIFECYCLE_STAGES.map((stage, idx) => {
            const isCurrent = currentStageLower === stage;

            return (
              <div key={stage} className="inline-flex items-center gap-1.5">
                <Chip color={isCurrent ? 'accent' : 'default'}>
                  {formatLifecycleLabel(stage)}
                </Chip>
                {idx < LIFECYCLE_STAGES.length - 1 && (
                  <ArrowRight size={12} className="text-[var(--muted)]" aria-hidden="true" />
                )}
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-64 max-w-full">
            <Select
              label="Giai đoạn mục tiêu"
              value={promoteTarget}
              options={PROMOTE_STAGE_OPTIONS}
              onChange={setPromoteTarget}
            />
          </div>
          <Button
            size="sm"
            variant="primary"
            isDisabled={overviewBusy}
            onPress={() => void handlePromoteStage()}
          >
            <span>Promote Stage</span>
          </Button>
        </div>
      </div>

      {/* Version Rollback Control */}
      {versionOptions.length > 0 && (
        <div className="flex flex-wrap items-end justify-between gap-2 rounded-lg border border-[var(--border)] p-3">
          <div className="w-72 max-w-full">
            <Select
              label="Khôi phục phiên bản (Rollback)"
              value={resolvedRollbackVersionId}
              options={versionOptions}
              onChange={setRollbackVersionId}
            />
          </div>
          <Button
            size="sm"
            variant="secondary"
            isDisabled={overviewBusy}
            onPress={() => void handleRollbackVersion()}
          >
            <History size={14} aria-hidden="true" />
            <span>Rollback Version</span>
          </Button>
        </div>
      )}

      {Object.keys(activeParams).length > 0 && (
        <div className="rounded-lg border border-[var(--border)] p-3">
          <div className="mb-2 text-xs font-semibold text-[var(--foreground)]">
            Tham số đầu vào (v{latestVersion?.versionNumber ?? 1})
          </div>
          <div className="flex flex-wrap gap-2">
            {Object.entries(activeParams).map(([k, v]) => (
              <div
                key={k}
                className="rounded-md bg-[var(--surface)] px-2.5 py-1 text-xs"
              >
                <span className="text-[var(--muted)]">{k}: </span>
                <span className="font-mono font-semibold text-[var(--foreground)]">
                  {String(v)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)]/70 p-3">
        <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[var(--foreground)]">
          <Code2 size={14} aria-hidden="true" />
          <span>Mã nguồn hiện tại ({detail.sourceType ?? 'pine'})</span>
        </div>
        <pre className="max-h-60 overflow-auto rounded bg-black/30 p-3 font-mono text-xs text-[var(--foreground)]">
          {activeCode}
        </pre>
      </div>

      {versionOptions.length >= 2 && (
        <div className="rounded-lg border border-[var(--border)] p-3">
          <div className="mb-2 text-xs font-semibold text-[var(--foreground)]">
            So sánh Diff giữa 2 phiên bản
          </div>
          <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Select
              label="Phiên bản cũ"
              value={resolvedLeftVersionId}
              options={versionOptions}
              onChange={setLeftVersionId}
            />
            <Select
              label="Phiên bản mới"
              value={resolvedRightVersionId}
              options={versionOptions}
              onChange={setRightVersionId}
            />
          </div>
          <pre
            className="max-h-48 overflow-auto rounded bg-black/30 p-2 font-mono text-xs"
            data-testid="version-diff-viewer"
          >
            {diffLines.length === 0
              ? 'Hai phiên bản đang chọn có nội dung giống nhau.'
              : diffLines.map((line, idx) => (
                  <div
                    key={idx}
                    className={
                      line.type === 'added'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : line.type === 'removed'
                          ? 'bg-red-500/15 text-red-300'
                          : 'text-[var(--muted)]'
                    }
                  >
                    {line.type === 'added' ? '+ ' : line.type === 'removed' ? '- ' : '  '}
                    {line.text}
                  </div>
                ))}
          </pre>
        </div>
      )}
    </div>
  );

  const backtestsContent = (
    <div className="flex flex-col gap-4 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-[var(--muted)]">
          Chạy Backtest, Walk-Forward/Monte Carlo (#22) và Lookahead-Bias Check (#46) ngay tại đây.
        </span>
        <Button
          size="sm"
          variant="primary"
          onPress={() => setRunnerModalOpen(true)}
        >
          <FlaskConical size={14} aria-hidden="true" />
          <span>Run Backtest & Anti-Overfit</span>
        </Button>
      </div>

      {backtests.length === 0 ? (
        <Alert
          status="default"
          title="Chưa có lịch sử Backtest"
        >
          Chạy backtest từ Chart, AI Agent hoặc MCP để lưu báo cáo tự động tại đây.
        </Alert>
      ) : (
        <>
          <Select
            label="Chọn lần chạy Backtest"
            value={resolvedBacktestId}
            options={backtestOptions}
            onChange={setSelectedBacktestId}
          />

          {activeBacktest && (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                <div className="rounded-lg border border-[var(--border)] p-2.5">
                  <div className="text-[11px] text-[var(--muted)]">Net Profit</div>
                  <div className="text-sm font-semibold text-emerald-400">
                    {formatMoney(activeBacktest.metrics?.netProfit)}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border)] p-2.5">
                  <div className="text-[11px] text-[var(--muted)]">Win Rate</div>
                  <div className="text-sm font-semibold">
                    {formatPct(activeBacktest.metrics?.winRate)}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border)] p-2.5">
                  <div className="text-[11px] text-[var(--muted)]">Profit Factor</div>
                  <div className="text-sm font-semibold">
                    {formatNum(activeBacktest.metrics?.profitFactor)}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border)] p-2.5">
                  <div className="text-[11px] text-[var(--muted)]">Sharpe</div>
                  <div className="text-sm font-semibold">
                    {formatNum(
                      activeBacktest.metrics?.sharpe ?? activeBacktest.metrics?.sharpeRatio,
                    )}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border)] p-2.5">
                  <div className="text-[11px] text-[var(--muted)]">Max DD</div>
                  <div className="text-sm font-semibold text-amber-400">
                    {formatPct(activeBacktest.metrics?.maxDrawdownPct)}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border)] p-2.5">
                  <div className="text-[11px] text-[var(--muted)]">Expectancy</div>
                  <div className="text-sm font-semibold">
                    {formatMoney(activeBacktest.metrics?.expectancy)}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)]/50 p-3 text-xs">
                <div className="flex items-center gap-1.5">
                  <ShieldAlert size={14} aria-hidden="true" />
                  <span>Overfit Risk:</span>
                  <Chip color={overfitRiskColor(activeBacktest.metrics?.overfitRisk)}>
                    {activeBacktest.metrics?.overfitRisk ?? 'LOW'}
                  </Chip>
                </div>
                <span>
                  Deflated Sharpe (DSR):{' '}
                  <strong>{formatNum(activeBacktest.metrics?.deflatedSharpe)}</strong>
                </span>
                <span>
                  Monte Carlo DD 95%:{' '}
                  <strong>{formatPct(activeBacktest.metrics?.monteCarloDd95)}</strong>
                </span>
              </div>

              {chartSvg.equityPath && (
                <div className="rounded-lg border border-[var(--border)] p-3">
                  <div className="mb-2 flex items-center justify-between text-xs">
                    <span className="font-semibold">Equity Curve & Drawdown</span>
                    <span className="text-[var(--muted)]">
                      {formatMoney(chartSvg.minEquity)} → {formatMoney(chartSvg.maxEquity)}
                    </span>
                  </div>
                  <svg
                    viewBox="0 0 560 140"
                    className="h-36 w-full"
                    role="img"
                    aria-label="Equity curve and drawdown chart"
                  >
                    <path
                      d={chartSvg.drawdownPath}
                      fill="none"
                      stroke="rgba(248, 113, 113, 0.55)"
                      strokeWidth="1.5"
                    />
                    <path
                      d={chartSvg.equityPath}
                      fill="none"
                      stroke="rgb(52, 211, 153)"
                      strokeWidth="2"
                    />
                  </svg>
                </div>
              )}

              <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border)] bg-[var(--surface)]/70 text-[11px] text-[var(--muted)]">
                    <tr>
                      <th className="px-3 py-2">Side</th>
                      <th className="px-3 py-2">Entry</th>
                      <th className="px-3 py-2">Exit</th>
                      <th className="px-3 py-2">Qty</th>
                      <th className="px-3 py-2">PnL</th>
                      <th className="px-3 py-2">Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {backtestTrades.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="px-3 py-4 text-center text-[var(--muted)]"
                        >
                          Báo cáo này không có bảng lệnh chi tiết.
                        </td>
                      </tr>
                    ) : (
                      backtestTrades.slice(0, 50).map((tr, idx) => (
                        <tr
                          key={tr.id ?? idx}
                          className="border-b border-[var(--border)]/50"
                        >
                          <td className="px-3 py-1.5 font-semibold">{tr.side}</td>
                          <td className="px-3 py-1.5">{formatNum(tr.entryPrice)}</td>
                          <td className="px-3 py-1.5">{formatNum(tr.exitPrice)}</td>
                          <td className="px-3 py-1.5">{tr.quantity ?? '—'}</td>
                          <td
                            className={`px-3 py-1.5 font-semibold ${
                              (tr.pnl ?? 0) < 0 ? 'text-red-400' : 'text-emerald-400'
                            }`}
                          >
                            {formatMoney(tr.pnl)}
                          </td>
                          <td className="px-3 py-1.5 text-[var(--muted)]">
                            {tr.reason ?? '—'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}

      <StrategyBacktestRunnerModal
        isOpen={runnerModalOpen}
        onOpenChange={setRunnerModalOpen}
        detail={detail}
        sourceCode={activeCode}
        latestVersionId={latestVersion?.id}
        activeBacktest={activeBacktest}
        onBacktestCompleted={() => onRefreshRequested?.()}
      />
    </div>
  );

  const ordersContent = (
    <div className="flex flex-col gap-4 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="w-72 max-w-full">
          <Select
            label="Lọc chế độ thực thi"
            value={orderModeFilter}
            options={ORDER_MODE_OPTIONS}
            onChange={setOrderModeFilter}
          />
        </div>
        <div className="flex items-center gap-2 text-xs text-[var(--muted)]">
          <Chip color="danger">REAL</Chip>
          <span>tách biệt rõ với</span>
          <Chip color="warning">DEMO</Chip>
          <Chip color="accent">PAPER</Chip>
        </div>
      </div>

      {/* Comparison Table: Backtest vs Paper/Demo vs Live */}
      <div className="rounded-lg border border-[var(--border)] p-3">
        <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold">
          <Activity size={14} aria-hidden="true" />
          <span>Đối chiếu hiệu năng: Backtest vs Paper Forward-Test vs Live</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border)] text-[11px] text-[var(--muted)]">
              <tr>
                <th className="px-2 py-1.5">Kênh</th>
                <th className="px-2 py-1.5">Số lệnh</th>
                <th className="px-2 py-1.5">Win Rate</th>
                <th className="px-2 py-1.5">Net PnL</th>
                <th className="px-2 py-1.5">Avg Slippage</th>
              </tr>
            </thead>
            <tbody>
              {comparisonRows.map((row) => (
                <tr
                  key={row.channel}
                  className="border-b border-[var(--border)]/40"
                >
                  <td className="px-2 py-1.5 font-medium">{row.channel}</td>
                  <td className="px-2 py-1.5">{row.trades}</td>
                  <td className="px-2 py-1.5">{formatPct(row.winRatePct)}</td>
                  <td className="px-2 py-1.5 font-semibold">{formatMoney(row.netPnl)}</td>
                  <td className="px-2 py-1.5">{formatNum(row.avgSlippage, 4)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Per-Strategy Orders Table */}
      <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
        <table
          className="w-full text-left text-xs"
          aria-label="Strategy orders table"
        >
          <thead className="border-b border-[var(--border)] bg-[var(--surface)]/70 text-[11px] text-[var(--muted)]">
            <tr>
              <th className="px-2.5 py-2">Mode</th>
              <th className="px-2.5 py-2">Tài khoản</th>
              <th className="px-2.5 py-2">Mã</th>
              <th className="px-2.5 py-2">Side</th>
              <th className="px-2.5 py-2">KL</th>
              <th className="px-2.5 py-2">Vào / Ra</th>
              <th className="px-2.5 py-2">Phí / Slip</th>
              <th className="px-2.5 py-2">PnL</th>
              <th className="px-2.5 py-2">Tín hiệu</th>
              <th className="px-2.5 py-2">Chart</th>
            </tr>
          </thead>
          <tbody>
            {filteredOrders.length === 0 ? (
              <tr>
                <td
                  colSpan={10}
                  className="px-3 py-6 text-center text-[var(--muted)]"
                >
                  Chưa có lệnh nào gắn với thuật toán này trong bộ lọc hiện tại.
                </td>
              </tr>
            ) : (
              filteredOrders.map((order) => {
                const mode = normalizeExecutionMode(order.executionMode);

                return (
                  <tr
                    key={order.id}
                    className={`border-b border-[var(--border)]/40 ${
                      mode === 'REAL' ? 'bg-red-500/5' : ''
                    }`}
                  >
                    <td className="px-2.5 py-2">
                      <Chip color={executionModeColor(mode)}>{mode}</Chip>
                    </td>
                    <td className="px-2.5 py-2">{order.brokerAccount}</td>
                    <td className="px-2.5 py-2 font-medium">{order.symbol}</td>
                    <td className="px-2.5 py-2 font-semibold">{order.side}</td>
                    <td className="px-2.5 py-2">{order.quantity}</td>
                    <td className="px-2.5 py-2 font-mono">
                      {formatNum(order.entryPrice)} / {formatNum(order.exitPrice)}
                    </td>
                    <td className="px-2.5 py-2 font-mono text-[var(--muted)]">
                      {formatNum(order.fee)} / {formatNum(order.slippage, 4)}
                    </td>
                    <td
                      className={`px-2.5 py-2 font-semibold ${
                        (order.pnl ?? 0) < 0 ? 'text-red-400' : 'text-emerald-400'
                      }`}
                    >
                      {formatMoney(order.pnl)}
                    </td>
                    <td className="max-w-[160px] truncate px-2.5 py-2 text-[var(--muted)]">
                      {order.signalReason ?? '—'}
                    </td>
                    <td className="px-2.5 py-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        onPress={() =>
                          navigate(
                            buildChartDeepLink({
                              symbol: order.symbol,
                              timeframe: order.timeframe ?? detail.timeframe,
                              strategyId: detail.id,
                              focusTime: order.createdAt,
                            }),
                          )
                        }
                      >
                        Xem nến
                      </Button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );

  const controlsContent = (
    <div className="flex flex-col gap-4 pt-3">
      {controlFeedback && (
        <Alert
          status={controlFeedback.status}
          title={controlFeedback.title}
          onDismiss={() => setControlFeedback(null)}
        >
          {controlFeedback.message}
        </Alert>
      )}

      <div className="rounded-lg border border-[var(--border)] p-4">
        <div className="mb-3 text-xs font-semibold text-[var(--foreground)]">
          Điều khiển vòng đời thuật toán
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            isDisabled={busyAction}
            onPress={() => void handleLifecycleChange('paper_running')}
          >
            <Play size={14} aria-hidden="true" />
            <span>Start Paper</span>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            isDisabled={busyAction}
            onPress={() => void handleLifecycleChange('paused')}
          >
            <Pause size={14} aria-hidden="true" />
            <span>Pause</span>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            isDisabled={busyAction}
            onPress={() => void handleLifecycleChange('stopped')}
          >
            <Square size={14} aria-hidden="true" />
            <span>Stop</span>
          </Button>
          <Button
            size="sm"
            variant="danger"
            isDisabled={busyAction}
            onPress={() => setKillModalOpen(true)}
          >
            <OctagonAlert size={14} aria-hidden="true" />
            <span>Kill Switch</span>
          </Button>
        </div>
      </div>

      <div className="rounded-lg border border-[var(--border)] p-4">
        <div className="mb-3 text-xs font-semibold text-[var(--foreground)]">
          Giới hạn rủi ro riêng cho thuật toán
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <NumberField
            label="Max Lot"
            value={maxLot}
            min={0.01}
            step={0.05}
            onChange={setMaxLot}
          />
          <NumberField
            label="Max Daily Loss (%)"
            value={maxDailyLossPct}
            min={0.1}
            max={100}
            step={0.5}
            onChange={setMaxDailyLossPct}
          />
          <Input
            label="Allowed Symbols (phân tách bằng dấu phẩy)"
            value={allowedSymbolsText}
            onChange={setAllowedSymbolsText}
            placeholder="XAUUSD, binance:BTCUSDT"
          />
        </div>
        <div className="mt-3">
          <Button
            size="sm"
            variant="primary"
            isDisabled={busyAction}
            onPress={() => void handleSaveRisk()}
          >
            Lưu giới hạn rủi ro
          </Button>
        </div>
      </div>

      <StrategyRuntimeControls
        detail={detail}
        latestVersionId={latestVersion?.id}
        orders={orders}
      />

      <ConfirmationDialog
        isOpen={killModalOpen}
        title="Xác nhận Kill Switch khẩn cấp"
        description={`Bạn chắc chắn muốn dừng ngay thuật toán "${detail.name}" và đóng toàn bộ vị thế mở gắn với thuật toán này?`}
        confirmLabel="Kích hoạt Kill Switch"
        cancelLabel="Hủy"
        closeLabel="Đóng"
        busy={busyAction}
        onConfirm={() => void handleConfirmKillSwitch()}
        onCancel={() => setKillModalOpen(false)}
      >
        <p className="text-xs text-[var(--muted)]">
          Hành động này chỉ tác động tới các vị thế có gắn tag của thuật toán{' '}
          <code>{detail.id}</code> và chuyển trạng thái về Stopped ngay lập tức.
        </p>
      </ConfirmationDialog>
    </div>
  );

  return (
    <Card
      title={detail.name}
      description={detail.description || `ID: ${detail.id}`}
      className="h-full"
    >
      <Tabs
        label="Strategy detail sections"
        value={activeTab}
        onChange={setActiveTab}
        items={[
          { id: 'overview', label: 'Overview & Code', content: overviewContent },
          {
            id: 'backtests',
            label: `Backtest Reports (${backtests.length})`,
            content: backtestsContent,
          },
          {
            id: 'orders',
            label: `Order & Trade History (${orders.length})`,
            content: ordersContent,
          },
          { id: 'controls', label: 'Controls & Risk', content: controlsContent },
        ]}
      />
    </Card>
  );
}
