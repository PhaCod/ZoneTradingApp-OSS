/** Wire types for `/api/trading/challenge/{instanceId}` (Core challenge_levels). */

export type ChallengePresetId =
  'ftmo-2step-phase1' | 'ftmo-2step-phase2' | 'ftmo-funded' | 'custom';

export type MaxLossMode = 'static' | 'trailing';
export type DailyBasis = 'balance' | 'max';

export interface ChallengeRules {
  preset: ChallengePresetId;
  initialBalance: number;
  dailyLossPercent: number;
  maxLossPercent: number;
  maxLossMode: MaxLossMode;
  profitTargetPercent: number | null;
  dailyResetTimeZone: string;
  dailyBasis: DailyBasis;
}

export interface ChallengeRulesDocument {
  instanceId: string;
  login: number;
  server: string;
  revision: number;
  rules: ChallengeRules | null;
}

export interface ChallengeMetrics {
  instanceId: string;
  login: number;
  server: string;
  currency?: string | null;
  asOf: number;
  balance: number;
  equity: number;
  revision: number;
  rules: ChallengeRules | null;
  configured: boolean;
  resetAt?: string;
  nextResetAt?: string;
  dayStartBalance?: number;
  dayStartEquity?: number | null;
  dayStartEquityObservedAt?: string | null;
  dailyBasisAmount?: number;
  dealsSinceReset?: number;
  dailyLossFloor?: number;
  dailyLossRemaining?: number;
  dailyLossBreached?: boolean;
  maxLossFloor?: number;
  maxLossRemaining?: number;
  maxLossBreached?: boolean;
  highWaterBalance?: number | null;
  profitTargetEquity?: number | null;
  profitTargetRemaining?: number | null;
  profitTargetReached?: boolean;
  targetProgress?: number | null;
}
