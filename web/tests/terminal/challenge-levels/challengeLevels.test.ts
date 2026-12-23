import { describe, expect, it } from 'vitest';

import {
  applyPreset,
  defaultRules,
  editRules,
  guessInitialBalance,
  validRules,
} from '../../../src/features/challenge-levels/model/presets.ts';
import { challengeErrorKey } from '../../../src/features/challenge-levels/hooks/useChallengeMetrics.ts';
import type { ChallengeMetrics } from '../../../src/features/challenge-levels/types.ts';
import { ApiError } from '../../../src/shared/api/http.ts';
import { en, vi } from '../../../src/shared/i18n/index.ts';
import { mt5EquityLevels } from '../../../src/features/terminal/pages/trading/useChallengeLevels.ts';

describe('challenge presets', () => {
  it('defaults to FTMO 2-Step phase 1 with a recognised account size', () => {
    const rules = defaultRules(101_234);
    expect(rules).toMatchObject({
      preset: 'ftmo-2step-phase1',
      initialBalance: 100_000,
      dailyLossPercent: 5,
      maxLossPercent: 10,
      profitTargetPercent: 10,
      dailyResetTimeZone: 'Europe/Prague',
      dailyBasis: 'balance',
      maxLossMode: 'static',
    });
    expect(guessInitialBalance(undefined)).toBe(100_000);
    expect(guessInitialBalance(7_321)).toBe(7_321);
  });

  it('applies phase 2 and funded targets and keeps the initial balance', () => {
    const rules = { ...defaultRules(), initialBalance: 50_000 };
    expect(applyPreset(rules, 'ftmo-2step-phase2').profitTargetPercent).toBe(5);
    const funded = applyPreset(rules, 'ftmo-funded');
    expect(funded.profitTargetPercent).toBeNull();
    expect(funded.initialBalance).toBe(50_000);
  });

  it('turns a preset into Custom only when a rule value changes', () => {
    const rules = defaultRules();
    expect(editRules(rules, { initialBalance: 200_000 }).preset).toBe(
      'ftmo-2step-phase1',
    );
    expect(editRules(rules, { dailyLossPercent: 4 }).preset).toBe('custom');
    expect(editRules(rules, { maxLossMode: 'trailing' }).preset).toBe('custom');
  });

  it('validates percentages and balance', () => {
    expect(validRules(defaultRules())).toBe(true);
    expect(validRules({ ...defaultRules(), initialBalance: 0 })).toBe(false);
    expect(validRules({ ...defaultRules(), dailyLossPercent: 0 })).toBe(false);
    expect(validRules({ ...defaultRules(), profitTargetPercent: null })).toBe(true);
  });
});

describe('challenge metrics consumers', () => {
  const metrics: ChallengeMetrics = {
    instanceId: 'ft',
    login: 1,
    server: 'Demo',
    asOf: 0,
    balance: 100_000,
    equity: 99_000,
    revision: 1,
    rules: null,
    configured: true,
    dailyLossFloor: 95_000,
    maxLossFloor: 90_000,
    profitTargetEquity: null,
  };

  it('maps Core floors to chart equity levels and hides unconfigured accounts', () => {
    expect(mt5EquityLevels(metrics)).toEqual({
      dailyLoss: 95_000,
      maxDrawdown: 90_000,
      profitTarget: undefined,
    });
    expect(mt5EquityLevels({ ...metrics, configured: false })).toEqual({});
    expect(mt5EquityLevels(null)).toEqual({});
  });

  it('maps Core error codes to localized messages', () => {
    expect(
      challengeErrorKey(
        new ApiError(503, 'x', { code: 'challenge_history_unsupported' }),
      ),
    ).toBe('challengeHistoryUnsupported');
    expect(challengeErrorKey(new ApiError(403, 'x'))).toBe('challengeNotPermitted');
    expect(challengeErrorKey(new Error('offline'))).toBe('challengeUnavailable');
  });

  it('has separate English and Vietnamese messages for every key', () => {
    const keys = Object.keys(en).filter((key) => key.startsWith('challenge'));
    expect(keys.length).toBeGreaterThan(20);
    for (const key of keys) {
      expect(vi[key as keyof typeof vi]).toBeTruthy();
    }
    expect(vi.challengeTitle).not.toBe(en.challengeTitle);
  });
});
