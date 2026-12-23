import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../shared/api/http.ts';
import { sessionStore } from '../auth/session.ts';
import * as strategiesApi from './api.ts';
import { scanScriptForLookaheadPatterns } from './helpers.ts';
import { StrategiesPage } from './StrategiesPage.tsx';
import type {
  RuntimeDeployment,
  StrategyDetail,
  StrategyRecord,
} from './types.ts';

function makeStrategy(overrides: Partial<StrategyRecord> = {}): StrategyRecord {
  return {
    id: 'str_alpha_01',
    name: 'BTC Momentum Alpha',
    description: 'Primary BTC trend strategy',
    sourceType: 'pine',
    symbol: 'binance:BTCUSDT',
    timeframe: '1h',
    lifecycleStatus: 'draft',
    createdByActor: 'codex',
    createdByLabel: 'Codex Local',
    latestVersionNumber: 2,
    latestBacktest: {
      id: 'bt_01',
      strategyId: 'str_alpha_01',
      mode: 'single_pine',
      symbolOrBasket: 'binance:BTCUSDT',
      timeframe: '1h',
      metrics: {
        netProfit: 1820.5,
        winRate: 61.5,
        profitFactor: 2.3,
        sharpe: 1.92,
        maxDrawdownPct: 5.8,
        expectancy: 55.2,
        totalTrades: 33,
        overfitRisk: 'LOW',
        deflatedSharpe: 1.48,
        monteCarloDd95: 7.9,
      },
      equityCurve: [
        { time: 1700000000, equity: 10000 },
        { time: 1700003600, equity: 11820.5 },
      ],
      trades: [
        {
          id: 'tr_1',
          symbol: 'binance:BTCUSDT',
          side: 'BUY',
          entryPrice: 62000,
          exitPrice: 63500,
          quantity: 0.1,
          pnl: 150,
          reason: 'EMA crossover',
        },
      ],
      createdAt: '2026-12-22T07:00:00Z',
    },
    orderStats: {
      totalOrders: 4,
      netPnl: 420.0,
      winRate: 75.0,
    },
    createdAt: '2026-12-22T06:00:00Z',
    updatedAt: '2026-12-22T07:00:00Z',
    ...overrides,
  };
}

function makeDetail(base: StrategyRecord, sourceOverride?: string): StrategyDetail {
  return {
    ...base,
    versions: [
      {
        id: 'ver_1',
        strategyId: base.id,
        versionNumber: 1,
        sourceCode: '//@version=6\nstrategy("v1")\nfast = ta.ema(close, 9)',
        params: { fast: 9, slow: 21 },
        notes: 'Initial draft',
        createdAt: '2026-12-22T06:00:00Z',
      },
      {
        id: 'ver_2',
        strategyId: base.id,
        versionNumber: 2,
        sourceCode:
          sourceOverride ??
          '//@version=6\nstrategy("v2")\nhtf = request.security(syminfo.tickerid, "D", close, lookahead=barmerge.lookahead_on)',
        params: { fast: 12, slow: 26 },
        notes: 'HTF filter added',
        createdAt: '2026-12-22T07:00:00Z',
      },
    ],
  };
}

function makeDeployment(overrides: Partial<RuntimeDeployment> = {}): RuntimeDeployment {
  return {
    deploymentId: 'dep_live_01',
    mode: 'PAPER_FORWARD',
    accountKey: 'paper:default',
    expectedTradeMode: 'PAPER',
    strategyId: 'str_alpha_01',
    status: 'RUNNING',
    workerAlive: true,
    ticksProcessed: 128,
    intentsEmitted: 6,
    ordersDispatched: 4,
    blockedOrdersCount: 2,
    circuitBreaker: {
      deploymentId: 'dep_live_01',
      halted: false,
      haltCode: '',
      haltReason: '',
      consecutiveErrors: 1,
      totalErrors: 1,
      feedAgeSec: 1.4,
      maxConsecutiveErrors: 3,
      maxStaleFeedSec: 30,
    },
    blockedOrders: [
      {
        clientOrderId: 'algo_blk_1',
        symbol: 'binance:BTCUSDT',
        side: 'BUY',
        code: 'NewsBlackout',
        guard: 'NewsBlackout',
        status: 'BLOCKED',
        message: 'Blocked by NewsBlackout window (CPI release)',
      },
      {
        clientOrderId: 'algo_blk_2',
        symbol: 'binance:BTCUSDT',
        side: 'SELL',
        code: 'StoplossGuard',
        guard: 'StoplossGuard',
        status: 'BLOCKED',
        message: 'Blocked by StoplossGuard cooldown',
      },
    ],
    ...overrides,
  };
}

describe('Strategies Pro UX (Issue #102)', () => {
  beforeAll(() => {
    if (typeof Element !== 'undefined' && !Element.prototype.getAnimations) {
      Element.prototype.getAnimations = () => [];
    }
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();

    sessionStore.set({
      user: { id: 'user-102', email: 'pro@zonetrading.dev' },
      accessToken: 'in-memory-token',
      refreshToken: 'in-memory-refresh',
    });

    vi.spyOn(strategiesApi, 'subscribeStrategyEvents').mockImplementation((opts) => {
      opts.onStateChange?.('connected');

      return { close: vi.fn() };
    });

    vi.spyOn(strategiesApi, 'listRuntimeDeployments').mockResolvedValue({
      deployments: [],
      count: 0,
    });
  });

  afterEach(() => {
    cleanup();
    sessionStore.set(null);
  });

  it('runs One-Click Backtest, Walk-Forward/Monte Carlo (#22), and Lookahead-Bias Check (#46) and refreshes history', async () => {
    const user = userEvent.setup();
    const strat = makeStrategy();

    vi.spyOn(strategiesApi, 'listStrategies').mockResolvedValue({
      strategies: [strat],
      count: 1,
    });
    vi.spyOn(strategiesApi, 'getStrategyDetail').mockResolvedValue(makeDetail(strat));
    const listBtSpy = vi.spyOn(strategiesApi, 'listStrategyBacktests').mockResolvedValue({
      backtests: [strat.latestBacktest!],
      count: 1,
    });
    vi.spyOn(strategiesApi, 'listStrategyOrders').mockResolvedValue({
      orders: [],
      count: 0,
    });

    const runBtSpy = vi.spyOn(strategiesApi, 'runStrategyBacktest').mockResolvedValue({
      ok: true,
      backtestRunId: 'bt_new_99',
      metrics: {
        netProfit: 2450.0,
        winRate: 64.0,
        sharpe: 2.15,
        totalTrades: 42,
      },
      trades: [{ side: 'BUY', pnl: 120 }, { side: 'SELL', pnl: -40 }],
    });

    const runWfSpy = vi.spyOn(strategiesApi, 'runWalkForwardValidation').mockResolvedValue({
      totalBars: 500,
      numWindows: 4,
      trainRatio: 0.7,
      inSampleMetrics: { sharpe: 2.1, winRate: 62 },
      outOfSampleMetrics: { sharpe: 1.55, winRate: 58 },
      overfitRisk: { level: 'MEDIUM' },
    });

    const runMcSpy = vi.spyOn(strategiesApi, 'runMonteCarloDrawdown').mockResolvedValue({
      tradeCount: 2,
      initialCapital: 10000,
      seed: 42,
      dd50Pct: 4.5,
      dd95Pct: 11.2,
    });

    const lookaheadSpy = vi
      .spyOn(strategiesApi, 'runLookaheadBiasCheck')
      .mockImplementation(async ({ source }) => {
        const staticWarnings = scanScriptForLookaheadPatterns(source);

        return {
          clean: staticWarnings.length === 0,
          hasLookaheadBias: staticWarnings.length > 0,
          staticWarnings,
          validationErrors: [],
          validationWarnings: [],
          durationMs: 12,
        };
      });

    render(<StrategiesPage />);

    const btTab = await screen.findByRole('tab', { name: /Backtest Reports/i });
    await user.click(btTab);

    await user.click(
      screen.getByRole('button', { name: /Run Backtest & Anti-Overfit/i }),
    );

    // 1. Trigger Backtest
    const runBacktestBtn = await screen.findByRole('button', {
      name: /^Chạy Backtest$/i,
    });
    const btCallsBefore = listBtSpy.mock.calls.length;
    await user.click(runBacktestBtn);

    await waitFor(() => {
      expect(runBtSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          strategyId: 'str_alpha_01',
          symbol: 'binance:BTCUSDT',
        }),
      );
      expect(screen.getByTestId('backtest-runner-result')).toHaveTextContent('bt_new_99');
      expect(listBtSpy.mock.calls.length).toBeGreaterThan(btCallsBefore);
    });

    // 2. Trigger Walk-Forward & Monte Carlo
    await user.click(screen.getByRole('button', { name: /Walk-Forward & MC/i }));
    await waitFor(() => {
      expect(runWfSpy).toHaveBeenCalledTimes(1);
      expect(runMcSpy).toHaveBeenCalledTimes(1);
      const panel = screen.getByTestId('anti-overfit-result');
      expect(panel).toHaveTextContent('Overfit: MEDIUM');
      expect(panel).toHaveTextContent('11.20%');
    });

    // 3. Trigger Lookahead-Bias Check (script contains barmerge.lookahead_on)
    await user.click(screen.getByRole('button', { name: /Lookahead-Bias Check/i }));
    await waitFor(() => {
      expect(lookaheadSpy).toHaveBeenCalledTimes(1);
      const lookahead = screen.getByTestId('lookahead-check-result');
      expect(lookahead).toHaveTextContent('LOOKAHEAD DETECTED');
      expect(lookahead).toHaveTextContent(/barmerge\.lookahead_on/i);
    });
  });

  it('handles lifecycle promote with friendly 409 gate explanation, version rollback, clone & new strategy', async () => {
    const user = userEvent.setup();
    const strat = makeStrategy({ lifecycleStatus: 'draft' });
    const clonedStrat = makeStrategy({
      id: 'str_clone_02',
      name: 'BTC Momentum Alpha (Copy)',
      lifecycleStatus: 'draft',
    });
    const createdStrat = makeStrategy({
      id: 'str_new_03',
      name: 'ETH Breakout Pro',
      symbol: 'binance:ETHUSDT',
      lifecycleStatus: 'draft',
    });

    vi.spyOn(strategiesApi, 'listStrategies').mockResolvedValue({
      strategies: [strat],
      count: 1,
    });
    vi.spyOn(strategiesApi, 'getStrategyDetail').mockResolvedValue(makeDetail(strat));
    vi.spyOn(strategiesApi, 'listStrategyBacktests').mockResolvedValue({
      backtests: [],
      count: 0,
    });
    vi.spyOn(strategiesApi, 'listStrategyOrders').mockResolvedValue({
      orders: [],
      count: 0,
    });

    // First promote returns 409 gate error, second succeeds
    const promoteSpy = vi
      .spyOn(strategiesApi, 'promoteStrategyLifecycle')
      .mockRejectedValueOnce(
        new ApiError(
          409,
          "Illegal lifecycle transition 'draft' -> 'paper_running'. Allowed next states: ['validated'].",
        ),
      )
      .mockResolvedValueOnce({ ...strat, lifecycleStatus: 'validated' });

    const rollbackSpy = vi
      .spyOn(strategiesApi, 'rollbackStrategyVersion')
      .mockResolvedValueOnce({
        id: 'ver_3',
        strategyId: strat.id,
        versionNumber: 3,
        sourceCode: '//@version=6\nstrategy("v1")',
        params: { fast: 9, slow: 21 },
        notes: 'Rollback to v1',
        createdAt: '2026-12-22T08:00:00Z',
      });

    const createSpy = vi
      .spyOn(strategiesApi, 'createStrategy')
      .mockResolvedValueOnce(clonedStrat)
      .mockResolvedValueOnce(createdStrat);

    render(<StrategiesPage />);

    const pipeline = await screen.findByTestId('lifecycle-promote-panel');
    expect(pipeline).toHaveTextContent('Draft');
    expect(pipeline).toHaveTextContent('Validated');
    expect(pipeline).toHaveTextContent('Backtested');
    expect(pipeline).toHaveTextContent('Paper Running');
    expect(pipeline).toHaveTextContent('Live Proposed');

    // 409 gate explanation
    await user.click(screen.getByRole('button', { name: /Promote Stage/i }));
    await waitFor(() => {
      expect(promoteSpy).toHaveBeenCalledWith('str_alpha_01', 'validated');
      expect(
        screen.getByText(/Chưa đủ điều kiện chuyển giai đoạn \(409\)/i),
      ).toBeInTheDocument();
    });

    // Retry promote succeeds
    await user.click(screen.getByRole('button', { name: /Promote Stage/i }));
    await waitFor(() => {
      expect(screen.getByText(/Promote vòng đời thành công/i)).toBeInTheDocument();
    });

    // Rollback version
    await user.click(screen.getByRole('button', { name: /Rollback Version/i }));
    await waitFor(() => {
      expect(rollbackSpy).toHaveBeenCalledWith('str_alpha_01', 1, 'Rollback to v1');
      expect(screen.getByText(/Rollback phiên bản thành công/i)).toBeInTheDocument();
    });

    // Clone Strategy
    await user.click(screen.getByRole('button', { name: /Clone Strategy/i }));
    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'BTC Momentum Alpha (Copy)',
          symbol: 'binance:BTCUSDT',
        }),
      );
    });

    // New Strategy Modal (click header button)
    const newButtons = screen.getAllByRole('button', { name: /New Strategy/i });
    await user.click(newButtons[0]!);
    const nameInput = await screen.findByLabelText(/Tên thuật toán/i);
    await user.type(nameInput, 'ETH Breakout Pro');
    await user.click(screen.getByRole('button', { name: /Tạo thuật toán/i }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'ETH Breakout Pro',
        }),
      );
    });
  });

  it('wires AlgoRuntime Controls (list, start, stop, halt), circuit-breaker halt reason, and NewsBlackout/StoplossGuard feed', async () => {
    const user = userEvent.setup();
    const strat = makeStrategy();
    const runningDep = makeDeployment();
    const haltedDep = makeDeployment({
      status: 'HALTED',
      circuitBreaker: {
        deploymentId: 'dep_live_01',
        halted: true,
        haltCode: 'stale_feed',
        haltReason: 'Stale market feed: 45.0s > max_stale_feed_sec=30.0s.',
        consecutiveErrors: 3,
        totalErrors: 3,
        feedAgeSec: 45.0,
        maxConsecutiveErrors: 3,
        maxStaleFeedSec: 30,
      },
    });
    const stoppedDep = makeDeployment({ status: 'STOPPED' });

    vi.spyOn(strategiesApi, 'listStrategies').mockResolvedValue({
      strategies: [strat],
      count: 1,
    });
    vi.spyOn(strategiesApi, 'getStrategyDetail').mockResolvedValue(makeDetail(strat));
    vi.spyOn(strategiesApi, 'listStrategyBacktests').mockResolvedValue({
      backtests: [],
      count: 0,
    });
    vi.spyOn(strategiesApi, 'listStrategyOrders').mockResolvedValue({
      orders: [],
      count: 0,
    });
    vi.spyOn(strategiesApi, 'listRuntimeDeployments').mockResolvedValue({
      deployments: [runningDep],
      count: 1,
    });
    const startSpy = vi
      .spyOn(strategiesApi, 'startRuntimeDeployment')
      .mockResolvedValue({
        status: 'started',
        deployment: makeDeployment({ deploymentId: 'dep_live_02' }),
      });
    const haltSpy = vi
      .spyOn(strategiesApi, 'haltRuntimeDeployment')
      .mockResolvedValue({
        status: 'halted',
        deployment: haltedDep,
      });
    const stopSpy = vi
      .spyOn(strategiesApi, 'stopRuntimeDeployment')
      .mockResolvedValue({
        status: 'stopped',
        deployment: stoppedDep,
      });

    render(<StrategiesPage />);

    const controlsTab = await screen.findByRole('tab', { name: /Controls & Risk/i });
    await user.click(controlsTab);

    const depCard = await screen.findByTestId('runtime-deployment-dep_live_01');
    expect(depCard).toHaveTextContent('RUNNING');
    expect(depCard).toHaveTextContent('1 / 3');

    // Live signal/rejection feed shows NewsBlackout & StoplossGuard
    const feed = screen.getByTestId('runtime-signal-feed');
    expect(feed).toHaveTextContent('NewsBlackout');
    expect(feed).toHaveTextContent('StoplossGuard');

    // Deploy new PAPER_FORWARD worker
    await user.click(screen.getByRole('button', { name: /Deploy Worker/i }));
    await waitFor(() => {
      expect(startSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: 'PAPER_FORWARD',
          strategyId: 'str_alpha_01',
        }),
      );
    });

    // Halt deployment -> shows circuit-breaker halt reason
    await user.click(within(depCard).getByRole('button', { name: /^Halt$/i }));
    await waitFor(() => {
      expect(haltSpy).toHaveBeenCalledWith(
        'dep_live_01',
        expect.objectContaining({ reason: 'operator_emergency_halt' }),
      );
      expect(depCard).toHaveTextContent('HALTED');
      expect(depCard).toHaveTextContent(/Stale market feed/i);
    });

    // Stop deployment
    await user.click(within(depCard).getByRole('button', { name: /Stop Worker/i }));
    await waitFor(() => {
      expect(stopSpy).toHaveBeenCalledWith('dep_live_01');
      expect(depCard).toHaveTextContent('STOPPED');
    });
  });

  it('compares 2-3 strategies side-by-side, detects overlapping exposure, and never renders NaN/Infinity', async () => {
    const user = userEvent.setup();
    const stratA = makeStrategy({
      id: 'str_cmp_1',
      name: 'Alpha Trend',
      symbol: 'binance:BTCUSDT',
    });
    const stratB = makeStrategy({
      id: 'str_cmp_2',
      name: 'Beta MeanRev',
      symbol: 'binance:BTCUSDT',
      latestBacktest: {
        ...stratA.latestBacktest!,
        id: 'bt_cmp_2',
        strategyId: 'str_cmp_2',
        metrics: {
          netProfit: Number.NaN,
          winRate: Number.POSITIVE_INFINITY,
          profitFactor: Number.NEGATIVE_INFINITY,
          sharpe: Number.NaN,
          maxDrawdownPct: 9.25,
        },
        trades: [{ side: 'BUY', pnl: 80 }],
      },
      orderStats: null,
    });
    const stratC = makeStrategy({
      id: 'str_cmp_3',
      name: 'Gold Swing',
      symbol: 'XAUUSD',
      orderStats: { totalOrders: 5, netPnl: -120.5, winRate: 40 },
    });

    vi.spyOn(strategiesApi, 'listStrategies').mockResolvedValue({
      strategies: [stratA, stratB, stratC],
      count: 3,
    });
    vi.spyOn(strategiesApi, 'getStrategyDetail').mockResolvedValue(makeDetail(stratA));
    vi.spyOn(strategiesApi, 'listStrategyBacktests').mockResolvedValue({
      backtests: [],
      count: 0,
    });
    vi.spyOn(strategiesApi, 'listStrategyOrders').mockResolvedValue({
      orders: [],
      count: 0,
    });

    render(<StrategiesPage />);

    await waitFor(() => {
      expect(screen.getByText('Beta MeanRev')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Compare \(0\)/i }));

    const comparePanel = await screen.findByTestId('strategy-compare-panel');
    const table = within(comparePanel).getByRole('table', {
      name: /strategy side-by-side comparison table/i,
    });

    // Overlapping symbol & direction exposure detected between Alpha Trend & Beta MeanRev
    const overlapWarn = within(comparePanel).getByTestId('compare-overlap-warning');
    expect(overlapWarn).toHaveTextContent('BINANCE:BTCUSDT');
    expect(overlapWarn).toHaveTextContent('LONG');

    // Finite-number guarantee: zero NaN / Infinity in rendered comparison table
    expect(table.textContent).not.toMatch(/\bNaN\b|\bInfinity\b/);
    expect(table).toHaveTextContent('9.25%');
  });
});
