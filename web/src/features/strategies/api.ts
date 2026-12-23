import { ApiError } from '../../shared/api/http.ts';
import { accountRequest } from '../auth/api.ts';
import type {
  BacktestHistoryResponse,
  CreateStrategyPayload,
  ExecutionMode,
  LookaheadCheckResult,
  MonteCarloPayload,
  MonteCarloResponse,
  PineValidateResponse,
  RunBacktestPayload,
  RunBacktestResponse,
  RuntimeDeploymentMutationResponse,
  RuntimeDeploymentsListResponse,
  StartRuntimeDeploymentPayload,
  StrategiesListResponse,
  StrategyDetail,
  StrategyLifecycleStatus,
  StrategyOrdersResponse,
  StrategyRecord,
  StrategyRiskConfig,
  StrategyVersion,
  StrategyWsEvent,
  WalkForwardPayload,
  WalkForwardResponse,
} from './types.ts';
import { scanScriptForLookaheadPatterns } from './helpers.ts';

export function isEndpointNotImplementedError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 || error.status === 405 || error.status === 501)
  );
}

export function formatApiErrorMessage(error: unknown, fallback: string): string {
  if (isEndpointNotImplementedError(error)) {
    return 'Endpoint điều khiển nâng cao chưa được kích hoạt trên Backend hiện tại (sẽ sẵn sàng ở Issue #40).';
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }

  return fallback;
}

export async function listStrategies(params?: {
  status?: string;
  createdBy?: string;
  symbol?: string;
  limit?: number;
}): Promise<StrategiesListResponse> {
  const qs = new URLSearchParams();
  if (params?.status && params.status !== 'all') {
    qs.set('status', params.status);
  }
  if (params?.createdBy && params.createdBy !== 'all') {
    qs.set('createdBy', params.createdBy);
  }
  if (params?.symbol && params.symbol.trim()) {
    qs.set('symbol', params.symbol.trim());
  }
  if (typeof params?.limit === 'number') {
    qs.set('limit', String(params.limit));
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : '';

  return accountRequest<StrategiesListResponse>(`/strategies${suffix}`);
}

export async function getStrategyDetail(strategyId: string): Promise<StrategyDetail> {
  return accountRequest<StrategyDetail>(
    `/strategies/${encodeURIComponent(strategyId)}`,
  );
}

export async function listStrategyBacktests(
  strategyId: string,
  limit = 100,
  includeCurves = true,
): Promise<BacktestHistoryResponse> {
  const qs = new URLSearchParams({
    limit: String(limit),
    includeCurves: includeCurves ? 'true' : 'false',
  });

  return accountRequest<BacktestHistoryResponse>(
    `/strategies/${encodeURIComponent(strategyId)}/backtests?${qs.toString()}`,
  );
}

export async function listStrategyOrders(
  strategyId: string,
  options?: { executionMode?: ExecutionMode | 'ALL'; limit?: number },
): Promise<StrategyOrdersResponse> {
  const qs = new URLSearchParams();
  if (options?.executionMode && options.executionMode !== 'ALL') {
    qs.set('tradeMode', options.executionMode);
  }
  if (typeof options?.limit === 'number') {
    qs.set('limit', String(options.limit));
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : '';

  return accountRequest<StrategyOrdersResponse>(
    `/strategies/${encodeURIComponent(strategyId)}/orders${suffix}`,
  );
}

export async function updateStrategyLifecycle(
  strategyId: string,
  lifecycleStatus: StrategyLifecycleStatus,
): Promise<StrategyRecord> {
  return accountRequest<StrategyRecord>(
    `/strategies/${encodeURIComponent(strategyId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ lifecycleStatus }),
    },
  );
}

export async function updateStrategyRiskConfig(
  strategyId: string,
  riskConfig: StrategyRiskConfig,
): Promise<StrategyRecord> {
  return accountRequest<StrategyRecord>(
    `/strategies/${encodeURIComponent(strategyId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ riskConfig }),
    },
  );
}

export async function triggerStrategyKillSwitch(
  strategyId: string,
): Promise<{ status: string; strategyId: string; closedPositions?: number }> {
  try {
    return await accountRequest<{
      status: string;
      strategyId: string;
      closedPositions?: number;
    }>(`/strategies/${encodeURIComponent(strategyId)}/kill-switch`, {
      method: 'POST',
      body: JSON.stringify({ closePositions: true }),
    });
  } catch (error) {
    // Graceful fallback to PATCH lifecycleStatus='stopped' if #40 kill-switch endpoint isn't live yet
    if (isEndpointNotImplementedError(error)) {
      await updateStrategyLifecycle(strategyId, 'stopped');

      return { status: 'stopped_via_fallback', strategyId, closedPositions: 0 };
    }
    throw error;
  }
}

export async function createStrategy(
  payload: CreateStrategyPayload,
): Promise<StrategyRecord> {
  return accountRequest<StrategyRecord>('/strategies', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function promoteStrategyLifecycle(
  strategyId: string,
  targetStatus: string,
): Promise<StrategyRecord> {
  return accountRequest<StrategyRecord>(
    `/strategies/${encodeURIComponent(strategyId)}/promote`,
    {
      method: 'POST',
      body: JSON.stringify({ targetStatus }),
    },
  );
}

export async function rollbackStrategyVersion(
  strategyId: string,
  targetVersion: number,
  notes = '',
): Promise<StrategyVersion> {
  return accountRequest<StrategyVersion>(
    `/strategies/${encodeURIComponent(strategyId)}/rollback`,
    {
      method: 'POST',
      body: JSON.stringify({ targetVersion, notes }),
    },
  );
}

export async function runStrategyBacktest(
  payload: RunBacktestPayload,
): Promise<RunBacktestResponse> {
  return accountRequest<RunBacktestResponse>('/agent/backtest', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function runWalkForwardValidation(
  payload: WalkForwardPayload,
): Promise<WalkForwardResponse> {
  return accountRequest<WalkForwardResponse>('/agent/quant/walk-forward', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function runMonteCarloDrawdown(
  payload: MonteCarloPayload,
): Promise<MonteCarloResponse> {
  return accountRequest<MonteCarloResponse>('/agent/quant/monte-carlo', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function validatePineSource(payload: {
  source: string;
  symbol?: string;
  timeframe?: string;
  limit?: number;
}): Promise<PineValidateResponse> {
  return accountRequest<PineValidateResponse>('/agent/pine/validate', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function runLookaheadBiasCheck(payload: {
  source: string;
  symbol?: string;
  timeframe?: string;
  limit?: number;
}): Promise<LookaheadCheckResult> {
  const staticWarnings = scanScriptForLookaheadPatterns(payload.source);
  let validationErrors: string[] = [];
  let validationWarnings: string[] = [];
  let durationMs: number | undefined;

  try {
    const res = await validatePineSource(payload);
    validationErrors = Array.isArray(res.diagnostics?.errors) ? res.diagnostics.errors : [];
    validationWarnings = Array.isArray(res.diagnostics?.warnings) ? res.diagnostics.warnings : [];
    durationMs = res.durationMs;
  } catch (error) {
    if (!isEndpointNotImplementedError(error)) {
      throw error;
    }
  }

  const dynamicLookaheadHit = validationWarnings.some((w) => /lookahead|repaint/i.test(w));
  const hasLookaheadBias = staticWarnings.length > 0 || dynamicLookaheadHit;

  return {
    clean: !hasLookaheadBias && validationErrors.length === 0,
    hasLookaheadBias,
    staticWarnings,
    validationErrors,
    validationWarnings,
    durationMs,
  };
}

export async function listRuntimeDeployments(): Promise<RuntimeDeploymentsListResponse> {
  return accountRequest<RuntimeDeploymentsListResponse>('/runtime/deployments');
}

export async function startRuntimeDeployment(
  payload: StartRuntimeDeploymentPayload,
): Promise<RuntimeDeploymentMutationResponse> {
  return accountRequest<RuntimeDeploymentMutationResponse>('/runtime/deployments', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function stopRuntimeDeployment(
  deploymentId: string,
): Promise<RuntimeDeploymentMutationResponse> {
  return accountRequest<RuntimeDeploymentMutationResponse>(
    `/runtime/deployments/${encodeURIComponent(deploymentId)}/stop`,
    {
      method: 'POST',
    },
  );
}

export async function haltRuntimeDeployment(
  deploymentId: string,
  payload: { reason?: string; activateKillSwitch?: boolean } = {},
): Promise<RuntimeDeploymentMutationResponse> {
  return accountRequest<RuntimeDeploymentMutationResponse>(
    `/runtime/deployments/${encodeURIComponent(deploymentId)}/halt`,
    {
      method: 'POST',
      body: JSON.stringify({
        reason: payload.reason ?? 'emergency_halt',
        activateKillSwitch: payload.activateKillSwitch ?? false,
      }),
    },
  );
}

export async function resetRuntimeCircuitBreaker(
  deploymentId: string,
): Promise<RuntimeDeploymentMutationResponse> {
  return accountRequest<RuntimeDeploymentMutationResponse>(
    `/runtime/deployments/${encodeURIComponent(deploymentId)}/circuit-breaker/reset`,
    {
      method: 'POST',
    },
  );
}

export type StrategyRealtimeConnectionState = 'connected' | 'fallback_polling' | 'disconnected';

export interface StrategyRealtimeHandle {
  close: () => void;
}

/**
 * Connects to `/ws/strategies` for realtime sync.
 * Browser WebSocket cannot attach custom Authorization headers, so if WS closes or errors
 * (e.g. 401/403/offline), we transition cleanly to a lightweight polling fallback without
 * crashing UI or ever storing tokens in localStorage.
 */
export function subscribeStrategyEvents(options: {
  onEvent: (event: StrategyWsEvent) => void;
  onFallbackPoll?: () => void;
  onStateChange?: (state: StrategyRealtimeConnectionState) => void;
  pollIntervalMs?: number;
}): StrategyRealtimeHandle {
  const { onEvent, onFallbackPoll, onStateChange, pollIntervalMs = 15_000 } = options;
  let closed = false;
  let ws: WebSocket | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  const startFallbackPolling = () => {
    if (closed || pollTimer !== null) {
      return;
    }
    onStateChange?.('fallback_polling');
    if (onFallbackPoll) {
      pollTimer = setInterval(() => {
        if (!closed) {
          onFallbackPoll();
        }
      }, pollIntervalMs);
    }
  };

  const stopFallbackPolling = () => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
    startFallbackPolling();
  } else {
    try {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${protocol}//${window.location.host}/ws/strategies`;
      ws = new WebSocket(url);

      ws.addEventListener('open', () => {
        if (closed) {
          return;
        }
        stopFallbackPolling();
        onStateChange?.('connected');
      });

      ws.addEventListener('message', (msg) => {
        if (closed || typeof msg.data !== 'string') {
          return;
        }
        try {
          const parsed = JSON.parse(msg.data) as StrategyWsEvent;
          if (
            parsed &&
            (parsed.type === 'strategy_updated' ||
              parsed.type === 'backtest_completed' ||
              parsed.type === 'strategy_order_updated')
          ) {
            onEvent(parsed);
          }
        } catch {
          // Ignore malformed frames
        }
      });

      ws.addEventListener('error', () => {
        if (!closed) {
          startFallbackPolling();
        }
      });

      ws.addEventListener('close', () => {
        if (!closed) {
          startFallbackPolling();
        }
      });
    } catch {
      startFallbackPolling();
    }
  }

  return {
    close: () => {
      closed = true;
      stopFallbackPolling();
      if (ws) {
        try {
          ws.close();
        } catch {
          // Ignore close errors
        }
        ws = null;
      }
      onStateChange?.('disconnected');
    },
  };
}
