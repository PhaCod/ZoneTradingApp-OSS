import type { MessageKey } from '../../../shared/i18n/index.ts';
import type { TradeOrderLeg, LegStatus } from '../types.ts';

export type LegTone = 'success' | 'danger' | 'warning' | 'default' | 'accent';

const TONES: Record<LegStatus, LegTone> = {
  ok: 'success',
  failed: 'danger',
  unknown: 'warning',
  skipped: 'default',
  pending: 'accent',
};

const LABELS: Record<LegStatus, MessageKey> = {
  ok: 'copyLegOk',
  failed: 'copyLegFailed',
  unknown: 'copyLegUnknown',
  skipped: 'copyLegSkipped',
  pending: 'copyLegPending',
};

/** Status explanations shown beside every leg; `unknown` must never invite a resend. */
const HINTS: Partial<Record<LegStatus, MessageKey>> = {
  unknown: 'copyLegUnknownHint',
  pending: 'copyLegPendingHint',
};

/** Core's MT5 trading-permission reasons (live_trading.trading_block_reason). */
const TRADING_BLOCKS: Record<string, MessageKey> = {
  'Trading is disabled for this MT5 account.': 'tradingBlockAccount',
  'Algorithmic trading is disabled for this account.': 'tradingBlockAlgoAccount',
  'Enable Algo Trading in the MT5 terminal.': 'tradingBlockAlgoTerminal',
  'Allow external Python trading in MT5: Tools → Options → Expert Advisors.':
    'tradingBlockPythonApi',
  // Older Core builds sent one combined message.
  'Enable trading and external Python trading in the connected MT5 terminal.':
    'tradingBlockGeneric',
  'Enable trading and external Python trading in MT5.': 'tradingBlockGeneric',
};

/** The localized key of a known MT5 trading-permission reason, else null. */
export function tradingBlockKey(reason: string | null | undefined): MessageKey | null {
  return (reason && TRADING_BLOCKS[reason.trim()]) || null;
}

export function legStatus(value: unknown): LegStatus {
  return value === 'ok' ||
    value === 'failed' ||
    value === 'skipped' ||
    value === 'pending' ||
    value === 'unknown'
    ? value
    : 'unknown';
}

export function legPresentation(leg: Pick<TradeOrderLeg, 'status'>) {
  const status = legStatus(leg.status);

  return { status, tone: TONES[status], label: LABELS[status], hint: HINTS[status] };
}

export function summarizeLegs(legs: readonly Pick<TradeOrderLeg, 'status'>[]) {
  const counts: Record<LegStatus, number> = {
    ok: 0,
    failed: 0,
    unknown: 0,
    skipped: 0,
    pending: 0,
  };
  for (const leg of legs) {
    counts[legStatus(leg.status)] += 1;
  }

  return {
    counts,
    total: legs.length,
    allOk: legs.length > 0 && counts.ok === legs.length,
    needsCheck: counts.unknown > 0,
    stillRunning: counts.pending > 0,
  };
}
