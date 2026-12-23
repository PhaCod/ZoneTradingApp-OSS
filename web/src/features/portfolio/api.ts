import { accountRequest } from '../auth/api.ts';
import type {
  ClosePositionRequest,
  ClosePositionResponse,
  ConnectionRecord,
  ConnectionsListResponse,
  CreateConnectionRequest,
  PortfolioAllocationResponse,
  PortfolioHistoryResponse,
  PortfolioHoldingsResponse,
  PortfolioSummaryResponse,
  PreflightConnectionRequest,
  PreflightConnectionResponse,
  ReportingCurrency,
  TestConnectionResponse,
  VaultExportResponse,
  VaultImportRequest,
  VaultImportResponse,
  VaultStatus,
} from './types.ts';

export async function getVaultStatus(): Promise<VaultStatus> {
  return accountRequest<VaultStatus>('/vault/status');
}

export async function setupVaultPin(pin: string): Promise<VaultStatus> {
  return accountRequest<VaultStatus>('/vault/setup-pin', {
    method: 'POST',
    body: JSON.stringify({ pin }),
  });
}

export async function unlockVault(pin: string): Promise<VaultStatus> {
  return accountRequest<VaultStatus>('/vault/unlock', {
    method: 'POST',
    body: JSON.stringify({ pin }),
  });
}

export async function lockVault(): Promise<VaultStatus> {
  return accountRequest<VaultStatus>('/vault/lock', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function exportVaultBackup(
  passphrase: string,
): Promise<VaultExportResponse> {
  return accountRequest<VaultExportResponse>('/vault/export', {
    method: 'POST',
    body: JSON.stringify({ passphrase }),
  });
}

export async function importVaultBackup(
  input: VaultImportRequest,
): Promise<VaultImportResponse> {
  return accountRequest<VaultImportResponse>('/vault/import', {
    method: 'POST',
    body: JSON.stringify({
      passphrase: input.passphrase,
      backupBase64: input.backupBase64,
    }),
  });
}

export async function listConnections(): Promise<ConnectionsListResponse> {
  return accountRequest<ConnectionsListResponse>('/connections');
}

export async function preflightConnection(
  input: PreflightConnectionRequest,
): Promise<PreflightConnectionResponse> {
  return accountRequest<PreflightConnectionResponse>('/connections/preflight', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function createConnection(
  input: CreateConnectionRequest,
): Promise<ConnectionRecord> {
  const payload = {
    ...input,
    tradeMode: input.tradeMode.toUpperCase(),
  };

  return accountRequest<ConnectionRecord>('/connections', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function deleteConnection(
  providerId: string,
  accountId: string,
): Promise<{ deleted?: boolean; ok?: boolean }> {
  return accountRequest<{ deleted?: boolean; ok?: boolean }>(
    `/connections/${encodeURIComponent(providerId)}/${encodeURIComponent(accountId)}`,
    {
      method: 'DELETE',
    },
  );
}

export async function testConnection(
  providerId: string,
  accountId: string,
): Promise<TestConnectionResponse> {
  return accountRequest<TestConnectionResponse>(
    `/connections/${encodeURIComponent(providerId)}/${encodeURIComponent(accountId)}/test`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
}

export async function getPortfolioSummary(
  currency: ReportingCurrency,
): Promise<PortfolioSummaryResponse> {
  return accountRequest<PortfolioSummaryResponse>(
    `/portfolio/summary?currency=${encodeURIComponent(currency)}`,
  );
}

export async function getPortfolioHistory(
  limit = 100,
): Promise<PortfolioHistoryResponse> {
  return accountRequest<PortfolioHistoryResponse>(
    `/portfolio/history?limit=${encodeURIComponent(String(limit))}`,
  );
}

export async function getPortfolioHoldings(params: {
  currency: ReportingCurrency;
  providerId?: string;
  accountId?: string;
  assetClass?: string;
  tradeMode?: string;
}): Promise<PortfolioHoldingsResponse> {
  const qs = new URLSearchParams({ currency: params.currency });
  if (params.providerId) {
    qs.set('providerId', params.providerId);
  }
  if (params.accountId) {
    qs.set('accountId', params.accountId);
  }
  if (params.assetClass) {
    qs.set('assetClass', params.assetClass);
  }
  if (params.tradeMode) {
    qs.set('tradeMode', params.tradeMode);
  }

  return accountRequest<PortfolioHoldingsResponse>(
    `/portfolio/holdings?${qs.toString()}`,
  );
}

export async function getPortfolioAllocation(
  currency: ReportingCurrency,
): Promise<PortfolioAllocationResponse> {
  return accountRequest<PortfolioAllocationResponse>(
    `/portfolio/allocation?currency=${encodeURIComponent(currency)}`,
  );
}

export async function runPortfolioBenchmarkRisk(payload: {
  symbols: string[];
  weights: Record<string, number>;
}): Promise<Record<string, unknown>> {
  return accountRequest<Record<string, unknown>>('/quant/benchmark-risk', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function emergencyFlattenPortfolio(input?: {
  accountKey?: string;
  activateKillSwitch?: boolean;
}): Promise<{
  status: string;
  flattenedAccounts: string[];
  closedPositions: number;
  cancelledOrders: number;
  killSwitchActivated: boolean;
  elapsedMs: number;
}> {
  return accountRequest('/portfolio/emergency-flatten', {
    method: 'POST',
    body: JSON.stringify({
      confirmFlatten: true,
      accountKey: input?.accountKey,
      activateKillSwitch: input?.activateKillSwitch ?? true,
    }),
  });
}

export async function runPortfolioRebalancePlan(payload: {
  holdings: Array<{ symbol: string; quantity: number; price: number }>;
  targetWeights: Record<string, number>;
  lotSize?: number;
  supportsShort?: boolean;
}): Promise<Record<string, unknown>> {
  return accountRequest<Record<string, unknown>>('/quant/rebalance/plan', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function closePosition(
  input: ClosePositionRequest,
): Promise<ClosePositionResponse> {
  return accountRequest<ClosePositionResponse>('/execution/autonomous-orders', {
    method: 'POST',
    body: JSON.stringify({
      accountKey: input.accountKey,
      clientOrderId: input.clientOrderId,
      symbol: input.symbol,
      side: input.side,
      orderType: 'MARKET',
      quantity: input.quantity,
      expectedTradeMode: input.expectedTradeMode,
      reduceOnly: true,
      botId: 'portfolio-quick-close',
    }),
  });
}
