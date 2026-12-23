import { accountRequest } from '../auth/api.ts';
import type {
  ChallengeMetrics,
  ChallengeRules,
  ChallengeRulesDocument,
} from './types.ts';

/** Read-only account metrics and owner-scoped rules; nothing here trades. */
const base = (instanceId: string) =>
  `/trading/challenge/${encodeURIComponent(instanceId)}`;

export const getChallengeRules = (instanceId: string, signal?: AbortSignal) =>
  accountRequest<ChallengeRulesDocument>(`${base(instanceId)}/rules`, { signal });

export const putChallengeRules = (
  instanceId: string,
  revision: number,
  rules: ChallengeRules | null,
) =>
  accountRequest<ChallengeRulesDocument>(`${base(instanceId)}/rules`, {
    method: 'PUT',
    body: JSON.stringify({ revision, rules }),
  });

export const getChallengeMetrics = (instanceId: string, signal?: AbortSignal) =>
  accountRequest<ChallengeMetrics>(`${base(instanceId)}/metrics`, { signal });
