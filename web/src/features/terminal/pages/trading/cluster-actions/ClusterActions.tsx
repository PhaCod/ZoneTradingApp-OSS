import { useEffect, useState } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { NotchedSlider } from '../../../../../shared/ui/index.ts';
import { closeNotchLabel } from '../partial-close-control/helpers.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { cn } from '../../../lib/utils.ts';
import {
  basketBreakEvenActions,
  closeClusterActions,
  clusterCloseNotches,
  clusterSummary,
  partialClusterActions,
  runActions,
  type ClusterPosition,
  type ExecutionPort,
} from '../../../services/orderBatch.ts';
import type { MarketQuote } from '../../../services/orderPlanning.ts';
import type { ReplaySide } from '../../../services/replayBroker.ts';
import './cluster-actions.css';

type Action = 'be' | 'close' | 'partial';
type Armed = { side: ReplaySide; action: Action } | null;

/**
 * Per-side basket actions. Every action needs a second explicit click and is
 * executed leg by leg through the mode's normal execution port.
 */
export function ClusterActions({
  symbol,
  positions,
  quote,
  currency,
  digits,
  priceOffset,
  stopsLevel = 0,
  exitCommissionPerLotSide = 0,
  port,
  disabled,
}: {
  symbol: string;
  positions: readonly ClusterPosition[];
  quote: MarketQuote | undefined;
  currency: string;
  digits: number;
  priceOffset: number;
  stopsLevel?: number;
  exitCommissionPerLotSide?: number;
  port: ExecutionPort | null;
  disabled?: boolean;
}) {
  const text = useTerminalText();
  const [armed, setArmed] = useState<Armed>(null);
  const [busy, setBusy] = useState(false);
  const [partial, setPartial] = useState<Partial<Record<ReplaySide, number>>>({});
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);
  useEffect(() => {
    setArmed(null);
    setStatus(null);
    setPartial({});
  }, [symbol]);
  const summaries = (['BUY', 'SELL'] as const)
    .map((side) =>
      clusterSummary(positions, side, quote, stopsLevel, exitCommissionPerLotSide),
    )
    .filter((summary) => summary != null);
  if (!summaries.length) {
    return null;
  }
  const partialLots = (side: ReplaySide, notches: readonly number[]) => {
    const chosen = partial[side];
    const total = notches[notches.length - 1] ?? 0;
    // Half the basket by default, rounded down to a lot step.
    const half = notches.find((value) => value >= total / 2 - 1e-9) ?? total;

    return chosen != null && chosen <= total + 1e-9 ? chosen : half;
  };
  const run = async (side: ReplaySide, action: Action) => {
    const summary = summaries.find((item) => item.side === side);
    if (!summary || !port || busy) {
      return;
    }
    if (armed?.side !== side || armed.action !== action) {
      setArmed({ side, action });

      return;
    }
    setArmed(null);
    let actions;
    if (action === 'close') {
      actions = closeClusterActions(summary.legs);
    } else if (action === 'partial') {
      const spec = summary.legs[0]?.instrument;
      const notches = spec ? clusterCloseNotches(summary.breakEven.quantity, spec) : [];
      actions = partialClusterActions(summary.legs, partialLots(side, notches)).actions;
      if (!actions.length) {
        setStatus({ ok: false, message: text('This position cannot be split.') });

        return;
      }
    } else if (summary.action && summary.action.type !== 'blocked') {
      actions = basketBreakEvenActions(
        summary.legs,
        summary.action.type,
        summary.action.price,
      );
    } else {
      setStatus({
        ok: false,
        message: text(
          summary.action?.type === 'blocked'
            ? summary.action.reason
            : 'A live price is required.',
        ),
      });

      return;
    }
    setBusy(true);
    try {
      const result = await runActions(port, actions);
      setStatus(
        result.error
          ? {
              ok: false,
              message: `${result.completed}/${actions.length} ${text('done')}. ${text('Stopped')}: ${text(result.error)}`,
            }
          : {
              ok: true,
              message: `${result.completed}/${actions.length} ${text('done')}`,
            },
      );
    } finally {
      setBusy(false);
    }
  };
  const price = (value: number) => (value + priceOffset).toFixed(digits);

  return (
    <section
      aria-label={`${symbol} clusters`}
      className="ticket-clusters"
    >
      <div className="ticket-section-heading">
        <span>
          <TerminalText label={'Clusters'} />
        </span>
      </div>
      {summaries.map((summary) => {
        const lots = Number(summary.breakEven.quantity.toFixed(8));
        const beType = summary.action?.type;
        const beLabel = beType === 'takeProfit' ? 'TP at basket BE' : 'BE all';
        const armedBe = armed?.side === summary.side && armed.action === 'be';
        const armedClose = armed?.side === summary.side && armed.action === 'close';
        const armedPartial = armed?.side === summary.side && armed.action === 'partial';
        const spec = summary.legs[0]?.instrument;
        const notches = spec ? clusterCloseNotches(summary.breakEven.quantity, spec) : [];
        const chosen = partialLots(summary.side, notches);
        const planned = partialClusterActions(summary.legs, chosen).lots;
        const sideLabel = summary.side === 'BUY' ? 'Buy' : 'Sell';

        return (
          <div
            key={summary.side}
            className="ticket-cluster"
            data-side={summary.side.toLowerCase()}
          >
            <div className="ticket-summary-row">
              <span className="ticket-cluster-title">
                {text(summary.side === 'BUY' ? 'Buy' : 'Sell')} ×{summary.legs.length} ·{' '}
                {lots} <TerminalText label={'lots'} />
              </span>
              <span
                className={cn(
                  'font-mono',
                  summary.pnl == null ? '' : summary.pnl < 0 ? 'text-sell' : 'text-buy',
                )}
              >
                {summary.pnl == null ? '—' : `${summary.pnl.toFixed(2)} ${currency}`}
              </span>
            </div>
            <div className="ticket-summary-row">
              <span>
                <TerminalText label={'Basket BE'} />
              </span>
              <span className="font-mono">{price(summary.breakEven.price)}</span>
            </div>
            <div className="ticket-cluster-actions">
              <ControlButton
                type="button"
                disabled={disabled || busy || !port || !beType || beType === 'blocked'}
                aria-pressed={armedBe}
                aria-label={`${summary.side === 'BUY' ? 'Buy' : 'Sell'} cluster break-even`}
                title={
                  beType === 'blocked'
                    ? text(
                        summary.action?.type === 'blocked' ? summary.action.reason : '',
                      )
                    : beType === 'takeProfit'
                      ? text('Under water: set TP of every leg at the basket break-even.')
                      : text('Set SL of every leg at the basket break-even.')
                }
                className="ticket-add-tp ticket-cluster-action"
                onClick={() => void run(summary.side, 'be')}
              >
                {armedBe ? `${text('Confirm')} · ${text(beLabel)}` : text(beLabel)}
              </ControlButton>
              <ControlButton
                type="button"
                disabled={disabled || busy || !port}
                aria-pressed={armedClose}
                aria-label={`Close all ${summary.side === 'BUY' ? 'buy' : 'sell'} positions`}
                className="ticket-add-tp ticket-cluster-action ticket-cluster-close"
                onClick={() => void run(summary.side, 'close')}
              >
                {armedClose
                  ? `${text('Confirm')} · ${text(summary.side === 'BUY' ? 'Close all buy' : 'Close all sell')}`
                  : text(summary.side === 'BUY' ? 'Close all buy' : 'Close all sell')}
              </ControlButton>
            </div>
            {notches.length > 1 && spec && (
              <div className="ticket-cluster-partial">
                <NotchedSlider
                  label={`${text(sideLabel)} · ${text('Partial close')}`}
                  hideLabel
                  className="ticket-cluster-slider"
                  notches={notches}
                  value={chosen}
                  step={spec.lotStep}
                  format={(value) =>
                    `${Math.round((value / summary.breakEven.quantity) * 100)}%`
                  }
                  output={`${chosen} ${text('lots')}`}
                  markLabel={(value, index, count) =>
                    closeNotchLabel(
                      value,
                      index,
                      count,
                      summary.breakEven.quantity,
                      text('All'),
                    )
                  }
                  isDisabled={disabled || busy || !port}
                  onChange={(value) => {
                    setPartial((current) => ({ ...current, [summary.side]: value }));
                    if (armedPartial) {
                      setArmed(null);
                    }
                  }}
                />
                <ControlButton
                  type="button"
                  disabled={disabled || busy || !port || planned <= 0}
                  aria-pressed={armedPartial}
                  aria-label={`Close ${planned} lots of the ${sideLabel.toLowerCase()} cluster`}
                  className="ticket-add-tp ticket-cluster-action ticket-cluster-close"
                  onClick={() => void run(summary.side, 'partial')}
                >
                  {armedPartial
                    ? `${text('Confirm')} · ${text('Close')} ${planned} ${text('lots')}`
                    : `${text('Close')} ${planned} ${text('lots')}`}
                </ControlButton>
              </div>
            )}
          </div>
        );
      })}
      {armed && (
        <ControlButton
          type="button"
          className="ticket-add-tp ticket-cluster-cancel"
          onClick={() => setArmed(null)}
        >
          <TerminalText label={'Cancel'} />
        </ControlButton>
      )}
      {status && (
        <p
          aria-live="polite"
          className={status.ok ? 'ticket-hint' : 'ticket-inline-error'}
        >
          {status.message}
        </p>
      )}
    </section>
  );
}
