import type { MessageKey } from '../../../shared/i18n/index.ts';
import type {
  MappingCandidate,
  MappingRules,
  MappingSuggestion,
  ResolvePrice,
} from '../types.ts';

export const MAX_PAIRS = 500;
const SYMBOL = /^[A-Za-z0-9._#+\-/!$&@ ]{1,64}$/;
const AFFIX = /^[A-Za-z0-9._#+\-/!$&@ ]{0,16}$/;

export const EMPTY_RULES: MappingRules = { pairs: {}, prefix: '', suffix: '' };

export interface RuleError {
  field: 'pairs' | 'prefix' | 'suffix';
  key?: string;
  message: MessageKey;
}

/** Mirrors Core's `invalid_symbol_mapping` checks so the form explains them early. */
export function validateRules(rules: MappingRules): RuleError[] {
  const errors: RuleError[] = [];
  const entries = Object.entries(rules.pairs);
  if (entries.length > MAX_PAIRS) {
    errors.push({ field: 'pairs', message: 'copyMappingTooManyPairs' });
  }
  const seen = new Set<string>();
  for (const [data, trade] of entries) {
    if (!SYMBOL.test(data.trim()) || !SYMBOL.test(trade.trim())) {
      errors.push({ field: 'pairs', key: data, message: 'copyMappingInvalidSymbol' });
    }
    const folded = data.trim().toUpperCase();
    if (seen.has(folded)) {
      errors.push({ field: 'pairs', key: data, message: 'copyMappingDuplicatePair' });
    }
    seen.add(folded);
  }
  if (!AFFIX.test(rules.prefix)) {
    errors.push({ field: 'prefix', message: 'copyMappingInvalidAffix' });
  }
  if (!AFFIX.test(rules.suffix)) {
    errors.push({ field: 'suffix', message: 'copyMappingInvalidAffix' });
  }

  return errors;
}

export function normalizeRules(rules: MappingRules): MappingRules {
  return {
    pairs: Object.fromEntries(
      Object.entries(rules.pairs)
        .map(([data, trade]) => [data.trim(), trade.trim()] as const)
        .filter(([data, trade]) => data && trade),
    ),
    prefix: rules.prefix.trim(),
    suffix: rules.suffix.trim(),
  };
}

export function isEmptyRules(rules: MappingRules | null | undefined): boolean {
  return !rules || (!Object.keys(rules.pairs).length && !rules.prefix && !rules.suffix);
}

export type SuggestionAction = 'none' | 'keep' | 'confirm' | 'choose';

export interface SuggestionRow {
  dataSymbol: string;
  status: MappingSuggestion['status'];
  current: string | null;
  currentExists: boolean;
  /** Proposed trade symbol; never set for an ambiguous match. */
  proposed: string | null;
  candidates: MappingCandidate[];
  action: SuggestionAction;
}

/**
 * Turns Core suggestions into editor rows. Unique matches are proposed but still
 * need an explicit confirm; ambiguous ones need the user to pick a candidate.
 */
export function suggestionRows(
  suggestions: readonly MappingSuggestion[],
): SuggestionRow[] {
  return suggestions.map((item) => {
    const current = item.current?.tradeSymbol ?? null;
    const unique = item.status === 'unique' || item.status === 'exact';
    const proposed =
      unique && item.candidates.length === 1
        ? (item.candidates[0]?.symbol ?? null)
        : null;
    let action: SuggestionAction = 'none';
    if (item.status === 'ambiguous') {
      action = 'choose';
    } else if (proposed && (proposed !== current || !item.currentExists)) {
      action = 'confirm';
    } else if (current && item.currentExists) {
      action = 'keep';
    }

    return {
      dataSymbol: item.dataSymbol,
      status: item.status,
      current,
      currentExists: item.currentExists,
      proposed: item.status === 'ambiguous' ? null : proposed,
      candidates: item.candidates,
      action,
    };
  });
}

/** The trade symbol a confirm would save, or null while a choice is still missing. */
export function confirmTarget(row: SuggestionRow, choice?: string | null): string | null {
  if (row.action === 'choose') {
    return choice && row.candidates.some((item) => item.symbol === choice)
      ? choice
      : null;
  }

  return row.action === 'confirm' ? row.proposed : null;
}

export function priceNotice(price: ResolvePrice | undefined | null) {
  if (!price || !price.available) {
    return { kind: 'unavailable' as const };
  }

  return {
    kind: price.warning ? ('warning' as const) : ('ok' as const),
    offset: price.offset ?? 0,
    offsetPercent: price.offsetPercent ?? 0,
    warnPercent: price.warnPercent ?? 0.1,
  };
}
