import { accountRequest } from '../auth/api.ts';
import type {
  AgentTokenRecord,
  AutonomyMode,
  CreateAgentTokenRequest,
  CreateAgentTokenResponse,
  ExecutionAutonomyState,
  Proposal,
  ProposalDecisionRequest,
  ProposalStatus,
  RevokeAgentTokenResponse,
  RiskPolicy,
} from './types.ts';

type TokensListResponse = AgentTokenRecord[] | { tokens: AgentTokenRecord[] };
type ProposalsListResponse = Proposal[] | { proposals: Proposal[] };

export async function listAgentTokens(): Promise<AgentTokenRecord[]> {
  const data = await accountRequest<TokensListResponse>('/agent/tokens');

  return Array.isArray(data) ? data : data.tokens;
}

export async function createAgentToken(
  input: CreateAgentTokenRequest,
): Promise<CreateAgentTokenResponse> {
  return accountRequest<CreateAgentTokenResponse>('/agent/tokens', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function revokeAgentToken(
  tokenId: string,
): Promise<RevokeAgentTokenResponse> {
  return accountRequest<RevokeAgentTokenResponse>(
    `/agent/tokens/${encodeURIComponent(tokenId)}`,
    {
      method: 'DELETE',
    },
  );
}

export async function listAgentProposals(status?: ProposalStatus): Promise<Proposal[]> {
  const query = status ? `?status=${encodeURIComponent(status)}` : '';
  const data = await accountRequest<ProposalsListResponse>(`/agent/proposals${query}`);

  return Array.isArray(data) ? data : data.proposals;
}

export async function approveAgentProposal(
  proposalId: string,
  body: ProposalDecisionRequest = {},
): Promise<Proposal> {
  return accountRequest<Proposal>(
    `/agent/proposals/${encodeURIComponent(proposalId)}/approve`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

export async function rejectAgentProposal(
  proposalId: string,
  body: ProposalDecisionRequest = {},
): Promise<Proposal> {
  return accountRequest<Proposal>(
    `/agent/proposals/${encodeURIComponent(proposalId)}/reject`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

export async function getAgentRiskPolicy(): Promise<RiskPolicy> {
  return accountRequest<RiskPolicy>('/agent/risk-policy');
}

export async function updateAgentRiskPolicy(policy: RiskPolicy): Promise<RiskPolicy> {
  return accountRequest<RiskPolicy>('/agent/risk-policy', {
    method: 'PUT',
    body: JSON.stringify(policy),
  });
}

export async function getExecutionAutonomy(): Promise<ExecutionAutonomyState> {
  return accountRequest<ExecutionAutonomyState>('/execution/autonomy');
}

export async function updateExecutionAutonomy(input: {
  autonomyMode: AutonomyMode;
  confirmLive?: boolean;
  maxOrdersPerMinute?: number;
  maxOrdersPerDay?: number;
  maxDailyLoss?: number;
  maxConsecutiveLosses?: number;
  maxConsecutiveRejects?: number;
}): Promise<ExecutionAutonomyState> {
  return accountRequest<ExecutionAutonomyState>('/execution/autonomy', {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export async function triggerExecutionKillSwitch(input: {
  active: boolean;
  reason?: string;
  closePositions?: boolean;
  cancelOrders?: boolean;
  resetCircuitBreaker?: boolean;
}): Promise<{
  status: string;
  killSwitchActive: boolean;
  reason: string;
  updatedAt: number;
  elapsedMs: number;
}> {
  return accountRequest('/execution/kill-switch', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}
