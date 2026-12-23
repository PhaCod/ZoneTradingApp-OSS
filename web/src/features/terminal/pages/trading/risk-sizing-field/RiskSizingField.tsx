import { useState } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import {
  lotsForRisk,
  stopForRisk,
  type InstrumentSpec,
} from '../../../services/orderPlanning.ts';
import type { ReplaySide } from '../../../services/replayBroker.ts';
import './risk-sizing-field.css';

/**
 * "SL from risk money": the user enters the money they accept to lose, then
 * either sizes lots from the current stop or places the stop from the lots.
 */
export function RiskSizingField({
  side,
  entryPrice,
  stopLoss,
  lots,
  instrument,
  currency,
  commissionPerLotSide = 0,
  disabled,
  onLots,
  onStopLoss,
}: {
  side: ReplaySide;
  /** Resolved broker entry (Ask/Bid for market orders). */
  entryPrice: number | undefined;
  /** Resolved broker stop loss, if entered. */
  stopLoss: number | undefined;
  lots: number;
  instrument: InstrumentSpec | undefined;
  currency: string;
  commissionPerLotSide?: number;
  disabled?: boolean;
  onLots: (lots: number) => void;
  onStopLoss: (price: number) => void;
}) {
  const text = useTerminalText();
  const [enabled, setEnabled] = useState(false);
  const [risk, setRisk] = useState('');
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const riskValue = Number(risk);
  const run = (target: 'lots' | 'stop') => {
    if (!instrument || !entryPrice) {
      setResult({
        ok: false,
        message: text('A live price is required for risk sizing.'),
      });

      return;
    }
    if (target === 'lots') {
      if (!stopLoss) {
        setResult({ ok: false, message: text('Enter a stop loss first.') });

        return;
      }
      const sized = lotsForRisk({
        risk: riskValue,
        entry: entryPrice,
        stopLoss,
        spec: instrument,
        commissionPerLotSide,
      });
      if (!sized.ok) {
        setResult({ ok: false, message: text(sized.error) });

        return;
      }
      onLots(sized.lots);
      setResult({
        ok: true,
        message: `${sized.lots} ${text('lots')} · ${text('risk')} ${sized.risk.toFixed(2)} ${currency}`,
      });

      return;
    }
    const placed = stopForRisk({
      risk: riskValue,
      entry: entryPrice,
      lots,
      side,
      spec: instrument,
      commissionPerLotSide,
    });
    if (!placed.ok) {
      setResult({ ok: false, message: text(placed.error) });

      return;
    }
    onStopLoss(placed.stopLoss);
    setResult({
      ok: true,
      message: `${text('SL')} ${placed.stopLoss} · ${text('risk')} ${placed.risk.toFixed(2)} ${currency}`,
    });
  };

  return (
    <div
      className="ticket-risk"
      // Enter in the risk field must never submit the surrounding order ticket.
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          event.preventDefault();
        }
      }}
    >
      <div className="ticket-section-heading">
        <span>
          <TerminalText label={'Risk sizing'} />
        </span>
        <ControlButton
          type="button"
          aria-pressed={enabled}
          aria-label="SL from risk money"
          className="ticket-one-click"
          onClick={() => {
            setEnabled((value) => !value);
            setResult(null);
          }}
        >
          <TerminalText label={enabled ? 'Risk money on' : 'Risk money off'} />
        </ControlButton>
      </div>
      {enabled && (
        <>
          <label className="ticket-field">
            <span className="ticket-field-label">
              <span>
                <TerminalText label={'Money to risk'} />
              </span>
              <span className="text-[10px]">{currency}</span>
            </span>
            <ControlInput
              aria-label="Risk money"
              type="number"
              min={0}
              step="any"
              value={risk}
              onChange={(event) => setRisk(event.target.value)}
              placeholder="100"
              className="ticket-input font-mono"
            />
          </label>
          <div className="ticket-risk-actions">
            <ControlButton
              type="button"
              disabled={disabled || !(riskValue > 0)}
              className="ticket-add-tp"
              onClick={() => run('lots')}
            >
              <TerminalText label={'Lots from SL'} />
            </ControlButton>
            <ControlButton
              type="button"
              disabled={disabled || !(riskValue > 0) || !(lots > 0)}
              className="ticket-add-tp"
              onClick={() => run('stop')}
            >
              <TerminalText label={'SL from lots'} />
            </ControlButton>
          </div>
          {result && (
            <p
              aria-live="polite"
              className={result.ok ? 'ticket-hint font-mono' : 'ticket-inline-error'}
            >
              {result.message}
            </p>
          )}
        </>
      )}
    </div>
  );
}
