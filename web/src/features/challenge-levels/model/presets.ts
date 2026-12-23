import type { ChallengePresetId, ChallengeRules } from '../types.ts';

type PresetValues = Omit<ChallengeRules, 'preset' | 'initialBalance'>;

const FTMO_BASE: PresetValues = {
  dailyLossPercent: 5,
  maxLossPercent: 10,
  maxLossMode: 'static',
  profitTargetPercent: 10,
  dailyResetTimeZone: 'Europe/Prague',
  dailyBasis: 'balance',
};

/** Mirrors Core's challenge_metrics.PRESETS; Custom keeps the user's values. */
export const CHALLENGE_PRESETS: Record<
  Exclude<ChallengePresetId, 'custom'>,
  PresetValues
> = {
  'ftmo-2step-phase1': FTMO_BASE,
  'ftmo-2step-phase2': { ...FTMO_BASE, profitTargetPercent: 5 },
  'ftmo-funded': { ...FTMO_BASE, profitTargetPercent: null },
};

export const PRESET_IDS: readonly ChallengePresetId[] = [
  'ftmo-2step-phase1',
  'ftmo-2step-phase2',
  'ftmo-funded',
  'custom',
];

export const RESET_TIME_ZONES = [
  'Europe/Prague',
  'UTC',
  'Europe/London',
  'America/New_York',
  'Asia/Ho_Chi_Minh',
] as const;

/** Common account sizes; a balance near one of them is the likely initial size. */
const SIZES = [5_000, 10_000, 25_000, 50_000, 100_000, 200_000, 400_000];

export function guessInitialBalance(balance: number | undefined): number {
  if (!balance || !Number.isFinite(balance) || balance <= 0) {
    return 100_000;
  }
  const near = SIZES.find((size) => Math.abs(balance - size) / size <= 0.12);

  return near ?? Math.round(balance);
}

export function applyPreset(
  rules: ChallengeRules,
  preset: ChallengePresetId,
): ChallengeRules {
  return preset === 'custom'
    ? { ...rules, preset }
    : { ...rules, ...CHALLENGE_PRESETS[preset], preset };
}

export function defaultRules(balance?: number): ChallengeRules {
  return {
    preset: 'ftmo-2step-phase1',
    initialBalance: guessInitialBalance(balance),
    ...CHALLENGE_PRESETS['ftmo-2step-phase1'],
  };
}

/** Editing any rule value turns a named preset into Custom. */
export function editRules(
  rules: ChallengeRules,
  change: Partial<Omit<ChallengeRules, 'preset'>>,
): ChallengeRules {
  const next = { ...rules, ...change };
  if (rules.preset === 'custom') {
    return next;
  }
  const preset = CHALLENGE_PRESETS[rules.preset];
  const keys = Object.keys(change) as (keyof typeof change)[];
  const changedPresetValue = keys.some(
    (key) => key !== 'initialBalance' && next[key] !== preset[key as keyof PresetValues],
  );

  return changedPresetValue ? { ...next, preset: 'custom' } : next;
}

export function validRules(rules: ChallengeRules): boolean {
  const percent = (value: number) => Number.isFinite(value) && value > 0 && value <= 100;

  return (
    Number.isFinite(rules.initialBalance) &&
    rules.initialBalance > 0 &&
    percent(rules.dailyLossPercent) &&
    percent(rules.maxLossPercent) &&
    (rules.profitTargetPercent === null ||
      (Number.isFinite(rules.profitTargetPercent) &&
        rules.profitTargetPercent > 0 &&
        rules.profitTargetPercent <= 1000))
  );
}
