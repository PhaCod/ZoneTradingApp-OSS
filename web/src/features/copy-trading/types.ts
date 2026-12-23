/** Wire types for account, route and direct-order APIs. */

export interface MappingRules {
  pairs: Record<string, string>;
  prefix: string;
  suffix: string;
}

export type Execution = 'paper' | 'live';

export interface TradeAccountDetails {
  login?: number;
  server?: string;
  company?: string;
  currency?: string;
  balance?: number;
  equity?: number;
}

export interface SummaryDataSource {
  id: string;
  providerId: string;
  providerIds?: string[];
  name: string;
  server?: string;
  brokerKey?: string;
  logoUrl?: string;
  connected: boolean | null;
  default: boolean;
}

export interface SummaryTradeAccount {
  instanceId: string;
  name: string;
  server?: string;
  brokerKey?: string;
  logoUrl?: string;
  role: string;
  status: string;
  connected: boolean;
  algoTradingEnabled: boolean | null;
  account: TradeAccountDetails | null;
  symbolMapping?: { instance: MappingRules; user: MappingRules } | null;
}

export interface TradeRoute {
  sourceId: string;
  targetInstanceId: string;
  rules: MappingRules;
}

export interface TradeRoutesDocument {
  revision: number;
  routes: TradeRoute[];
}

export interface TradingSummary {
  user: {
    displayName?: string;
    liveTrading: boolean;
    mode: Execution;
    tradeInstances: string[];
  };
  dataSources: SummaryDataSource[];
  tradeAccounts: SummaryTradeAccount[];
  defaultTerminalGranted: boolean;
}

export interface AuthAccess {
  authenticated: boolean;
  displayName?: string;
  liveTrading?: boolean;
  tradeInstances?: string[];
  dataSource?: string;
  dataProviderId?: string;
  dataSources?: string[];
  dataProviderIds?: string[];
  /** False when this guest may read no MT5 terminal (free exchange data only). */
  mt5Data?: boolean;
  /** First chart symbol for such guests, e.g. `binance-futures:XAUUSDT`. */
  defaultSymbol?: string | null;
}

export interface MappingResponse {
  instanceId: string;
  instance: MappingRules;
  user: MappingRules;
}

export type SuggestionStatus = 'exact' | 'unique' | 'ambiguous' | 'none';

export interface MappingCandidate {
  symbol: string;
  prefix: string;
  suffix: string;
}

export interface MappingSuggestion {
  symbol: string;
  dataSymbol: string;
  current: { dataSymbol: string; tradeSymbol: string | null; rule: string | null };
  currentExists: boolean;
  status: SuggestionStatus;
  candidates: MappingCandidate[];
  requiresConfirmation: boolean;
}

export interface QuoteSide {
  bid?: number;
  ask?: number;
  spread?: number;
  mid?: number;
}

export interface ResolvePrice {
  available: boolean;
  warning: boolean;
  data?: QuoteSide | null;
  trade?: QuoteSide | null;
  offset?: number;
  offsetPercent?: number;
  spreadDifference?: number;
  warnPercent?: number;
}

export interface ResolveResponse {
  instanceId: string;
  symbol: string;
  dataSymbol: string;
  tradeSymbol: string;
  rule: string;
  exists: boolean;
  price?: ResolvePrice;
}

export type LegStatus = 'ok' | 'failed' | 'unknown' | 'skipped' | 'pending';

export interface TradeOrderLeg {
  instanceId: string;
  status: LegStatus;
  requestId?: string;
  code?: string | number | null;
  message?: string | null;
  ticket?: number | null;
  volume?: number | null;
  price?: number | null;
  symbol?: string | null;
  side?: string | null;
  kind?: string | null;
  latencyMs?: number | null;
  mappedSymbol?: string | null;
  candidates?: unknown[];
}

export type OrderSide = 'BUY' | 'SELL';
export type OrderKind = 'MARKET' | 'LIMIT' | 'STOP';

export interface DirectOrderInput {
  requestId: string;
  symbol: string;
  side: OrderSide;
  kind: OrderKind;
  quantity: number;
  price?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  targets: Array<{ instanceId: string; tradeSymbol?: string | null }>;
  timeoutSeconds?: number;
  expectedMode?: Execution;
}

export interface DirectOrderRecord {
  requestId: string;
  mode: Execution;
  symbol: string;
  side: OrderSide;
  kind: OrderKind;
  quantity: number;
  createdAt: number;
  legs: TradeOrderLeg[];
}
