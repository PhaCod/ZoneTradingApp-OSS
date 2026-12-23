import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Play,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { useState } from 'react';

import {
  Alert,
  Button,
  Chip,
  Input,
  Modal,
  NumberField,
  Select,
  Spinner,
} from '../../shared/ui/index.ts';
import type { SelectOption } from '../../shared/ui/index.ts';
import {
  formatApiErrorMessage,
  runLookaheadBiasCheck,
  runMonteCarloDrawdown,
  runStrategyBacktest,
  runWalkForwardValidation,
} from './api.ts';
import {
  extractFiniteNumber,
  formatMoney,
  formatNum,
  formatPct,
  normalizeOverfitLevel,
  overfitRiskColor,
} from './helpers.ts';
import type {
  BacktestRun,
  LookaheadCheckResult,
  MonteCarloResponse,
  RunBacktestResponse,
  StrategyDetail,
  WalkForwardResponse,
} from './types.ts';

interface StrategyBacktestRunnerModalProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  detail: StrategyDetail;
  sourceCode: string;
  latestVersionId?: string;
  activeBacktest?: BacktestRun | null;
  onBacktestCompleted: () => void;
}

const TIMEFRAME_OPTIONS: SelectOption[] = [
  { value: '5m', label: '5m' },
  { value: '15m', label: '15m' },
  { value: '1h', label: '1h' },
  { value: '4h', label: '4h' },
  { value: '1d', label: '1d' },
];

const WF_STRATEGY_OPTIONS: SelectOption[] = [
  { value: 'ema_crossover', label: 'EMA Crossover' },
  { value: 'rsi_reversion', label: 'RSI Reversion' },
];

export function StrategyBacktestRunnerModal({
  isOpen,
  onOpenChange,
  detail,
  sourceCode,
  latestVersionId,
  activeBacktest,
  onBacktestCompleted,
}: StrategyBacktestRunnerModalProps) {
  const [symbol, setSymbol] = useState(detail.symbol || 'binance:BTCUSDT');
  const [timeframe, setTimeframe] = useState(detail.timeframe || '1h');
  const [barLimit, setBarLimit] = useState<number>(500);
  const [capital, setCapital] = useState<number>(10000);
  const [numWindows, setNumWindows] = useState<number>(4);
  const [simulations, setSimulations] = useState<number>(500);
  const [wfStrategy, setWfStrategy] = useState<'ema_crossover' | 'rsi_reversion'>(
    'ema_crossover',
  );

  const [runningBacktest, setRunningBacktest] = useState(false);
  const [runningAntiOverfit, setRunningAntiOverfit] = useState(false);
  const [runningLookahead, setRunningLookahead] = useState(false);

  const [backtestResult, setBacktestResult] = useState<RunBacktestResponse | null>(null);
  const [walkForwardResult, setWalkForwardResult] = useState<WalkForwardResponse | null>(
    null,
  );
  const [monteCarloResult, setMonteCarloResult] = useState<MonteCarloResponse | null>(
    null,
  );
  const [lookaheadResult, setLookaheadResult] = useState<LookaheadCheckResult | null>(
    null,
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleRunBacktest = async () => {
    setRunningBacktest(true);
    setErrorMsg(null);
    try {
      const res = await runStrategyBacktest({
        source: sourceCode,
        symbol: symbol.trim() || detail.symbol,
        timeframe,
        limit: Math.max(50, Math.round(barLimit)),
        capital: Math.max(100, capital),
        strategyId: detail.id,
        strategyVersionId: latestVersionId,
      });
      setBacktestResult(res);
      onBacktestCompleted();
    } catch (err) {
      setErrorMsg(formatApiErrorMessage(err, 'Không thể chạy Backtest.'));
    } finally {
      setRunningBacktest(false);
    }
  };

  const handleRunWalkForwardAndMonteCarlo = async () => {
    setRunningAntiOverfit(true);
    setErrorMsg(null);
    try {
      const wf = await runWalkForwardValidation({
        symbol: symbol.trim() || detail.symbol,
        timeframe,
        limit: Math.max(50, Math.round(barLimit)),
        numWindows: Math.max(2, Math.min(20, Math.round(numWindows))),
        trainRatio: 0.7,
        strategy: wfStrategy,
        initialCapital: Math.max(100, capital),
      });
      setWalkForwardResult(wf);

      const tradesSource = backtestResult?.trades ?? activeBacktest?.trades ?? [];
      const finitePnls = tradesSource
        .map((t) => extractFiniteNumber(t.pnl))
        .filter((v): v is number => v !== null);

      if (finitePnls.length > 0) {
        const mc = await runMonteCarloDrawdown({
          tradePnls: finitePnls,
          initialCapital: Math.max(100, capital),
          simulations: Math.max(50, Math.min(20000, Math.round(simulations))),
          seed: 42,
        });
        setMonteCarloResult(mc);
      } else {
        setMonteCarloResult(null);
      }
    } catch (err) {
      setErrorMsg(
        formatApiErrorMessage(err, 'Không thể chạy Walk-Forward / Monte Carlo.'),
      );
    } finally {
      setRunningAntiOverfit(false);
    }
  };

  const handleRunLookaheadCheck = async () => {
    setRunningLookahead(true);
    setErrorMsg(null);
    try {
      const res = await runLookaheadBiasCheck({
        source: sourceCode,
        symbol: symbol.trim() || detail.symbol,
        timeframe,
        limit: Math.max(50, Math.min(5000, Math.round(barLimit))),
      });
      setLookaheadResult(res);
    } catch (err) {
      setErrorMsg(formatApiErrorMessage(err, 'Không thể kiểm tra Lookahead-Bias.'));
    } finally {
      setRunningLookahead(false);
    }
  };

  const wfRiskLevel = walkForwardResult
    ? normalizeOverfitLevel(walkForwardResult.overfitRisk)
    : null;
  const mcDd95 = monteCarloResult
    ? extractFiniteNumber(monteCarloResult.dd95Pct ?? monteCarloResult.p95DrawdownPct)
    : null;
  const mcDd50 = monteCarloResult
    ? extractFiniteNumber(monteCarloResult.dd50Pct ?? monteCarloResult.medianDrawdownPct)
    : null;

  return (
    <Modal
      hideTrigger
      label="Backtest Runner"
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      title={`One-Click Backtest & Anti-Overfit — ${detail.name}`}
      closeLabel="Đóng"
      className="max-w-2xl"
    >
      <div className="flex flex-col gap-4">
        {errorMsg && (
          <Alert
            status="danger"
            title="Lỗi thực thi"
            onDismiss={() => setErrorMsg(null)}
          >
            {errorMsg}
          </Alert>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Input
            label="Symbol"
            value={symbol}
            onChange={setSymbol}
            placeholder="binance:BTCUSDT"
          />
          <Select
            label="Timeframe"
            value={timeframe}
            options={TIMEFRAME_OPTIONS}
            onChange={setTimeframe}
          />
          <NumberField
            label="Bars Limit"
            value={barLimit}
            min={50}
            max={5000}
            step={50}
            onChange={setBarLimit}
          />
          <NumberField
            label="Initial Capital ($)"
            value={capital}
            min={100}
            step={1000}
            onChange={setCapital}
          />
          <NumberField
            label="Walk-Forward Windows"
            value={numWindows}
            min={2}
            max={20}
            step={1}
            onChange={setNumWindows}
          />
          <Select
            label="WF Baseline Model"
            value={wfStrategy}
            options={WF_STRATEGY_OPTIONS}
            onChange={(v) =>
              setWfStrategy(v === 'rsi_reversion' ? 'rsi_reversion' : 'ema_crossover')
            }
          />
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <Button
            size="sm"
            variant="primary"
            isDisabled={runningBacktest}
            onPress={() => void handleRunBacktest()}
          >
            {runningBacktest ? (
              <Spinner />
            ) : (
              <Play size={14} aria-hidden="true" />
            )}
            <span>{runningBacktest ? 'Đang chạy...' : 'Chạy Backtest'}</span>
          </Button>

          <Button
            size="sm"
            variant="secondary"
            isDisabled={runningAntiOverfit}
            onPress={() => void handleRunWalkForwardAndMonteCarlo()}
          >
            {runningAntiOverfit ? (
              <Spinner />
            ) : (
              <Activity size={14} aria-hidden="true" />
            )}
            <span>
              {runningAntiOverfit ? 'Đang kiểm định...' : 'Walk-Forward & MC'}
            </span>
          </Button>

          <Button
            size="sm"
            variant="secondary"
            isDisabled={runningLookahead}
            onPress={() => void handleRunLookaheadCheck()}
          >
            {runningLookahead ? (
              <Spinner />
            ) : (
              <ShieldAlert size={14} aria-hidden="true" />
            )}
            <span>
              {runningLookahead ? 'Đang quét...' : 'Lookahead-Bias Check'}
            </span>
          </Button>
        </div>

        <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
          <span>Monte Carlo Simulations: {simulations}</span>
          <div className="w-40">
            <NumberField
              label="MC Runs"
              labelHidden
              value={simulations}
              min={50}
              max={10000}
              step={100}
              onChange={setSimulations}
            />
          </div>
        </div>

        {/* Backtest result */}
        {backtestResult && (
          <div
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)]/60 p-3 text-xs"
            data-testid="backtest-runner-result"
          >
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-1.5 font-semibold">
                <Sparkles size={14} aria-hidden="true" />
                <span>Kết quả Backtest</span>
              </div>
              <Chip color={backtestResult.ok ? 'success' : 'danger'}>
                {backtestResult.ok ? 'COMPLETED' : 'FAILED'}
              </Chip>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div>
                <div className="text-[11px] text-[var(--muted)]">Net Profit</div>
                <div className="font-semibold text-emerald-400">
                  {formatMoney(backtestResult.metrics?.netProfit)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--muted)]">Win Rate</div>
                <div className="font-semibold">
                  {formatPct(backtestResult.metrics?.winRate)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--muted)]">Sharpe</div>
                <div className="font-semibold">
                  {formatNum(
                    backtestResult.metrics?.sharpe ??
                      backtestResult.metrics?.sharpeRatio,
                  )}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--muted)]">Trades</div>
                <div className="font-semibold">
                  {backtestResult.metrics?.totalTrades ??
                    backtestResult.trades?.length ??
                    0}
                </div>
              </div>
            </div>
            {backtestResult.backtestRunId && (
              <div className="mt-2 text-[11px] text-[var(--muted)]">
                Đã lưu báo cáo <code>{backtestResult.backtestRunId}</code> và tự động làm mới lịch sử.
              </div>
            )}
          </div>
        )}

        {/* Walk-Forward & Monte Carlo result */}
        {walkForwardResult && (
          <div
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)]/60 p-3 text-xs"
            data-testid="anti-overfit-result"
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="font-semibold">
                Walk-Forward ({walkForwardResult.numWindows} windows) & Monte Carlo
              </span>
              {wfRiskLevel && (
                <Chip color={overfitRiskColor(wfRiskLevel)}>
                  Overfit: {wfRiskLevel}
                </Chip>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div>
                <div className="text-[11px] text-[var(--muted)]">IS Sharpe</div>
                <div className="font-semibold">
                  {formatNum(
                    walkForwardResult.inSampleMetrics?.sharpe ??
                      walkForwardResult.inSampleMetrics?.sharpeRatio,
                  )}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--muted)]">OOS Sharpe</div>
                <div className="font-semibold">
                  {formatNum(
                    walkForwardResult.outOfSampleMetrics?.sharpe ??
                      walkForwardResult.outOfSampleMetrics?.sharpeRatio,
                  )}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--muted)]">MC DD 50%</div>
                <div className="font-semibold">{formatPct(mcDd50)}</div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--muted)]">MC DD 95%</div>
                <div className="font-semibold text-amber-400">
                  {formatPct(mcDd95)}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Lookahead-Bias Check result */}
        {lookaheadResult && (
          <div data-testid="lookahead-check-result">
            {lookaheadResult.hasLookaheadBias ? (
              <Alert
                status="danger"
                title="Cảnh báo Lookahead-Bias được phát hiện!"
              >
                <div className="flex flex-col gap-1.5 text-xs">
                  <div className="flex items-center gap-1.5">
                    <AlertTriangle size={14} aria-hidden="true" />
                    <Chip color="danger">LOOKAHEAD DETECTED</Chip>
                  </div>
                  <ul className="list-disc pl-4">
                    {lookaheadResult.staticWarnings.map((w, idx) => (
                      <li key={`static-${idx}`}>{w}</li>
                    ))}
                    {lookaheadResult.validationWarnings.map((w, idx) => (
                      <li key={`val-${idx}`}>{w}</li>
                    ))}
                  </ul>
                </div>
              </Alert>
            ) : (
              <Alert
                status={lookaheadResult.clean ? 'success' : 'warning'}
                title={
                  lookaheadResult.clean
                    ? 'Không phát hiện Lookahead-Bias'
                    : 'Không có Lookahead-Bias nhưng có lỗi biên dịch Pine'
                }
              >
                <div className="flex flex-col gap-1 text-xs">
                  <div className="flex items-center gap-1.5">
                    <CheckCircle2 size={14} aria-hidden="true" />
                    <Chip color="success">LOOKAHEAD CLEAN</Chip>
                  </div>
                  {lookaheadResult.validationErrors.length > 0 && (
                    <ul className="list-disc pl-4 text-red-300">
                      {lookaheadResult.validationErrors.map((err, idx) => (
                        <li key={idx}>{err}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </Alert>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
