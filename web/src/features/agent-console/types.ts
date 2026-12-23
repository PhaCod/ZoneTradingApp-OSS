export const AGENT_SCOPES = [
  {
    id: 'read:market',
    label: 'Read Market',
    description: 'Read OHLCV candles and deterministic market structure facts.',
    elevated: false,
  },
  {
    id: 'read:portfolio',
    label: 'Read Portfolio',
    description: 'Read paper/live balances, positions, open orders, risk policy, and audit summary.',
    elevated: false,
  },
  {
    id: 'run:backtest',
    label: 'Run Backtest',
    description: 'Validate Pine scripts and execute headless strategy backtests.',
    elevated: false,
  },
  {
    id: 'write:workspace',
    label: 'Write Workspace',
    description: 'Save and update Pine strategies in your workspace.',
    elevated: false,
  },
  {
    id: 'trade:paper',
    label: 'Paper Trading',
    description: 'Place, modify, close, or cancel orders in your Paper Broker book.',
    elevated: false,
  },
  {
    id: 'propose:live',
    label: 'Propose Live / Portfolio',
    description: 'Submit live order or portfolio adjustment proposals for human approval.',
    elevated: true,
  },
  {
    id: 'trade:live',
    label: 'Trade Live (Opt-In)',
    description: 'Reserved for opt-in automated live execution (requires Risk Policy opt-in + human approval).',
    elevated: true,
  },
] as const;

export type AgentScope = (typeof AGENT_SCOPES)[number]['id'];

export interface AgentTokenRecord {
  id: string;
  name: string;
  scopes: AgentScope[];
  prefix: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface CreateAgentTokenRequest {
  name: string;
  scopes: AgentScope[];
  expiresInDays: number;
}

export interface CreateAgentTokenResponse {
  token: string;
  record: AgentTokenRecord;
}

export interface RevokeAgentTokenResponse {
  revoked: boolean;
  id: string;
  revokedAt: string;
}

export type AutonomyMode =
  | 'APPROVAL_REQUIRED'
  | 'AUTONOMOUS_PAPER'
  | 'AUTONOMOUS_LIVE';

export interface BotBreakerStatus {
  paused: boolean;
  pauseReason: string;
  trippedAt: number | null;
  dailyLoss: number;
  consecutiveLosses: number;
  consecutiveRejects: number;
  ordersLastMinute: number;
  ordersLastDay: number;
}

export interface ExecutionAutonomyState {
  autonomyMode: AutonomyMode;
  allowLiveExecution: boolean;
  maxOrdersPerMinute: number;
  maxOrdersPerDay: number;
  maxDailyLoss: number;
  maxDailyDrawdownPct: number;
  maxConsecutiveLosses: number;
  maxConsecutiveRejects: number;
  maxNotionalExposure: number;
  killSwitchActive: boolean;
  killSwitchReason: string;
  killSwitchUpdatedAt: number;
  bots: Record<string, BotBreakerStatus>;
}

export interface RiskPolicy {
  max_lot: number;
  max_daily_drawdown_pct: number;
  max_open_positions: number;
  allowed_symbols: string[];
  require_sl: boolean;
  allow_live_execution: boolean;
  autonomy_mode?: AutonomyMode;
  max_orders_per_minute?: number;
  max_orders_per_day?: number;
  max_daily_loss?: number;
  max_consecutive_losses?: number;
  max_consecutive_rejects?: number;
  max_notional_exposure?: number;
}

export interface RiskViolation {
  code?: string;
  field?: string;
  message: string;
}

export type RiskMessage = RiskViolation | string;

export interface RiskCheckResult {
  passed: boolean;
  violations: RiskMessage[];
  warnings: RiskMessage[];
}

export type ProposalKind = 'live_order' | 'portfolio_adjustment';

export type ProposalStatus = 'pending' | 'approved' | 'rejected' | 'expired';

export interface LiveOrderPayload {
  targetInstanceId?: string;
  symbol: string;
  side: string;
  orderKind: string;
  quantity: number;
  price?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
}

export type PortfolioAdjustmentAction =
  | 'close_partial'
  | 'close_full'
  | 'modify_sl_tp'
  | 'cancel_order'
  | 'update_copy_route';

export interface PortfolioAdjustmentChange {
  action: PortfolioAdjustmentAction;
  symbol?: string;
  ticket?: string;
  quantity?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  sourceInstanceId?: string;
  targetInstanceIds?: string[];
  lotMultiplier?: number;
  enabled?: boolean;
  note?: string;
}

export interface PortfolioAdjustmentPayload {
  targetAccount?: string;
  changes: PortfolioAdjustmentChange[];
}

export interface Proposal {
  id: string;
  ownerId: string;
  tokenId: string | null;
  kind: ProposalKind;
  status: ProposalStatus;
  title: string;
  rationale: string;
  payload: LiveOrderPayload | PortfolioAdjustmentPayload;
  riskCheck: RiskCheckResult;
  expiresAt: string;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
  executionResult: Record<string, unknown> | null;
}

export interface ProposalDecisionRequest {
  note?: string;
}

export function formatRiskMessage(item: RiskMessage): string {
  if (typeof item === 'string') {
    return item;
  }

  return item.code ? `[${item.code}] ${item.message}` : item.message;
}

export function isLiveOrderPayload(
  kind: ProposalKind,
  payload: Proposal['payload'],
): payload is LiveOrderPayload {
  return kind === 'live_order' && 'symbol' in payload;
}

export function isPortfolioAdjustmentPayload(
  kind: ProposalKind,
  payload: Proposal['payload'],
): payload is PortfolioAdjustmentPayload {
  return kind === 'portfolio_adjustment' && 'changes' in payload;
}
