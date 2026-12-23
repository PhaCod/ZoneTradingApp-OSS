export type TradeMode = 'real' | 'demo' | 'paper';

export type BrokerProviderId =
  | 'paper'
  | 'binance'
  | 'binance-futures'
  | 'okx'
  | 'bybit'
  | 'vn-dnse'
  | 'vn-ssi'
  | 'alpaca'
  | 'mt5'
  | (string & {});

export type ReportingCurrency = 'USD' | 'VND';

export interface VaultStatus {
  configured: boolean;
  locked: boolean;
  autoLockSeconds: number;
  dpapiEnabled: boolean;
  sdkEnabled: boolean;
}

export interface ConnectionRecord {
  providerId: string;
  accountId: string;
  label: string;
  tradeMode: TradeMode;
  status: string;
  apiKeyPreview: string;
  permissions: string[];
  capabilities: string[];
}

export interface ConnectionsListResponse {
  vaultLocked: boolean;
  sdkEnabled: boolean;
  connections: ConnectionRecord[];
}

export interface PreflightConnectionRequest {
  providerId: string;
  apiKey: string;
  apiSecret?: string;
  passphrase?: string;
  testnet?: boolean;
}

export interface PreflightConnectionResponse {
  ok: boolean;
  providerId: string;
  classification: 'read_only' | 'trade_enabled' | string;
  canRead: boolean;
  canTrade: boolean;
  canWithdraw: boolean;
  ipRestricted: boolean;
}

export interface CreateConnectionRequest {
  providerId: string;
  accountId: string;
  label?: string;
  apiKey: string;
  apiSecret: string;
  passphrase?: string;
  tradeMode: TradeMode;
  permissions?: string[];
  testnet?: boolean;
  metadata?: Record<string, unknown>;
}

export interface TestConnectionResponse {
  ok: boolean;
  providerId: string;
  accountId: string;
  status: string;
  latencyMs: number;
  detail?: string;
}

export interface PortfolioBucketSummary {
  netWorth: number;
  balance: number;
  equity: number;
  freeMargin: number;
  unrealizedPnl: number;
  accountCount: number;
}

export interface PortfolioAccountRow {
  accountKey: string;
  providerId: string;
  accountId: string;
  label: string;
  tradeMode: TradeMode;
  status: string;
  currency: string;
  balance: number;
  equity: number;
  freeMargin: number;
  unrealizedPnl: number;
  convertedEquity: number;
}

export interface DegradedAccount {
  accountKey: string;
  providerId: string;
  accountId: string;
  reason: string;
}

export interface CrossProviderExposure {
  underlying: string;
  netExposureUsd: number;
  grossExposureUsd: number;
  providers: string[];
  multiProvider: boolean;
  positionsCount: number;
}

export interface PortfolioSummaryResponse {
  reportingCurrency: ReportingCurrency;
  fallbackMode: boolean;
  realSummary: PortfolioBucketSummary;
  virtualSummary: PortfolioBucketSummary;
  accounts: PortfolioAccountRow[];
  degradedAccounts: DegradedAccount[];
  crossProviderExposure: CrossProviderExposure[];
  asOfMs: number;
}

export interface PortfolioHistorySnapshot {
  asOfMs: number;
  reportingCurrency?: ReportingCurrency;
  realNetWorth?: number;
  virtualNetWorth?: number;
  [key: string]: unknown;
}

export interface PortfolioHistoryResponse {
  snapshots: PortfolioHistorySnapshot[];
}

export type AssetClass =
  | 'crypto_spot'
  | 'crypto_futures'
  | 'vn_stock'
  | 'us_stock'
  | 'forex_cfd'
  | 'cash';

export interface AssetHolding {
  providerId: string;
  accountId: string;
  tradeMode: string;
  assetClass: AssetClass;
  symbol: string;
  underlying: string;
  quantity: number;
  freeQty: number;
  lockedQty: number;
  avgEntryPrice: number;
  marketPrice: number;
  marketValue: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  allocationPct: number;
  currency: string;
  extra: Record<string, unknown>;
}

export interface PortfolioHoldingsResponse {
  reportingCurrency: ReportingCurrency;
  asOfMs: number;
  holdings: AssetHolding[];
  count: number;
  realTotalEquity: number;
  virtualTotalEquity: number;
  realTotalExposure: number;
  virtualTotalExposure: number;
  degradedAccounts: DegradedAccount[];
  fallbackMode?: boolean;
}

export interface AllocationSlice {
  key: string;
  value: number;
  pct: number;
}

export interface PortfolioAllocationResponse {
  reportingCurrency: ReportingCurrency;
  asOfMs: number;
  byAssetClass: AllocationSlice[];
  byProvider: AllocationSlice[];
  byUnderlying: AllocationSlice[];
  degradedAccounts: DegradedAccount[];
  fallbackMode?: boolean;
}

export interface VaultExportResponse {
  format: string;
  backupBase64: string;
  bytes: number;
}

export interface VaultImportRequest {
  passphrase: string;
  backupBase64: string;
}

export interface VaultImportResponse extends VaultStatus {
  imported: number;
}

export interface ClosePositionRequest {
  accountKey: string;
  clientOrderId: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  quantity: number;
  expectedTradeMode: 'PAPER' | 'DEMO' | 'LIVE';
  reduceOnly: true;
}

export interface ClosePositionResponse {
  status: string;
  receipt?: Record<string, unknown>;
}
