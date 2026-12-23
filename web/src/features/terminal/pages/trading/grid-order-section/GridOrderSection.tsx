import { ChevronDown, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { gridOrderInputs, type BatchResult } from '../../../services/orderBatch.ts';
import {
  buildGrid,
  MAX_GRID_LEGS,
  newOrderGroup,
  type GridBracket,
} from '../../../services/orderPlanning.ts';
import type {
  ReplayInstrument,
  ReplayQuote,
  ReplaySide,
} from '../../../services/replayBroker.ts';
import type { ReplayOrderInput } from '../../../services/replayTradingStore.ts';
import { smartBrokerPrice } from '../smartPrice.ts';
import './grid-order-section.css';

type BracketMode = GridBracket['mode'];
const BRACKET_MODES: BracketMode[] = ['none', 'price', 'offset'];
const BRACKET_LABELS: Record<BracketMode, string> = {
  none: 'None',
  price: 'Price',
  offset: 'Distance',
};

/** Grid / cluster ladder: count, step, optional lot multiplier and shared SL/TP. */
export function GridOrderSection({
  side,
  instrument,
  quote,
  baseLots,
  digits,
  priceOffset,
  disabled,
  onPlace,
}: {
  side: ReplaySide;
  instrument: ReplayInstrument | undefined;
  quote: ReplayQuote | undefined;
  baseLots: number;
  digits: number;
  priceOffset: number;
  disabled?: boolean;
  onPlace: (inputs: ReplayOrderInput[]) => Promise<BatchResult>;
}) {
  const text = useTerminalText();
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState('');
  const [count, setCount] = useState('3');
  const [step, setStep] = useState('');
  const [stepUnit, setStepUnit] = useState<'price' | 'points'>('price');
  const [lotMode, setLotMode] = useState<'multiply' | 'add'>('multiply');
  const [factor, setFactor] = useState('1');
  const [slMode, setSlMode] = useState<BracketMode>('none');
  const [sl, setSl] = useState('');
  const [tpMode, setTpMode] = useState<BracketMode>('none');
  const [tp, setTp] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const tickSize = instrument?.tickSize ?? 10 ** -digits;
  const reference = side === 'BUY' ? quote?.ask : quote?.bid;
  const brokerPrice = (raw: string, higher: boolean) =>
    smartBrokerPrice(raw, reference, higher, digits, tickSize, priceOffset);
  const bracket = (mode: BracketMode, raw: string, higher: boolean): GridBracket =>
    mode === 'none'
      ? { mode }
      : mode === 'price'
        ? { mode, value: brokerPrice(raw, higher) }
        : { mode, value: Math.abs(Number(raw)) };
  const plan = useMemo(() => {
    if (!open || !instrument || !quote) {
      return null;
    }
    const startPrice = brokerPrice(start, side === 'SELL');
    if (!startPrice) {
      return null;
    }

    return buildGrid({
      side,
      startPrice,
      count: Number(count),
      step: Number(step) || 0,
      stepUnit,
      baseLots,
      lotMode,
      lotFactor: Number(factor),
      stopLoss: bracket(slMode, sl, side === 'SELL'),
      takeProfit: bracket(tpMode, tp, side === 'BUY'),
      quote,
      spec: instrument,
    });
    // brokerPrice/bracket are derived from the listed inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    open,
    instrument,
    quote,
    side,
    start,
    count,
    step,
    stepUnit,
    baseLots,
    lotMode,
    factor,
    slMode,
    sl,
    tpMode,
    tp,
    priceOffset,
    digits,
  ]);
  const chart = (price: number | null) =>
    price == null ? '—' : (price + priceOffset).toFixed(digits);
  const place = async () => {
    if (!plan?.ok || !instrument || busy) {
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const result = await onPlace(
        gridOrderInputs(plan.legs, instrument, side, newOrderGroup()),
      );
      setStatus(
        result.error
          ? {
              ok: false,
              message: `${result.completed}/${plan.legs.length} ${text('orders placed')}. ${text('Stopped')}: ${text(result.error)}`,
            }
          : {
              ok: true,
              message: `${result.completed}/${plan.legs.length} ${text('orders placed')}`,
            },
      );
    } catch (error) {
      setStatus({
        ok: false,
        message: text(error instanceof Error ? error.message : 'Order failed'),
      });
    } finally {
      setBusy(false);
    }
  };
  const segmented = <T extends string>(
    label: string,
    values: readonly T[],
    value: T,
    onChange: (value: T) => void,
    labels: Record<T, string>,
  ) => (
    <div
      role="group"
      aria-label={label}
      className="ticket-order-types ticket-grid-segmented"
    >
      {values.map((item) => (
        <ControlButton
          key={item}
          type="button"
          aria-pressed={value === item}
          className="ticket-order-type"
          onClick={() => onChange(item)}
        >
          <TerminalText label={labels[item]} />
        </ControlButton>
      ))}
    </div>
  );

  return (
    <div
      className="ticket-grid"
      // Enter inside grid fields must never submit the surrounding single-order ticket.
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          event.preventDefault();
        }
      }}
    >
      <ControlButton
        type="button"
        aria-expanded={open}
        aria-label="Grid orders"
        className="ticket-grid-toggle"
        onClick={() => setOpen((value) => !value)}
      >
        {open ? (
          <ChevronDown
            size={12}
            aria-hidden="true"
          />
        ) : (
          <ChevronRight
            size={12}
            aria-hidden="true"
          />
        )}
        <span>
          <TerminalText label={'Grid / cluster orders'} />
        </span>
      </ControlButton>
      {open && (
        <div className="ticket-grid-body">
          <div className="ticket-grid-row">
            <label className="ticket-field">
              <span>
                <TerminalText label={'First level'} />
              </span>
              <ControlInput
                aria-label="Grid first price"
                type="number"
                step="any"
                value={start}
                onChange={(event) => setStart(event.target.value)}
                placeholder="Price"
                className="ticket-input font-mono"
              />
            </label>
            <label className="ticket-field">
              <span>
                <TerminalText label={'Orders'} />
              </span>
              <ControlInput
                aria-label="Grid order count"
                type="number"
                min={1}
                max={MAX_GRID_LEGS}
                step={1}
                value={count}
                onChange={(event) => setCount(event.target.value)}
                className="ticket-input font-mono"
              />
            </label>
          </div>
          <div className="ticket-grid-row">
            <label className="ticket-field">
              <span>
                <TerminalText label={'Step'} />
              </span>
              <ControlInput
                aria-label="Grid step"
                type="number"
                min={0}
                step="any"
                value={step}
                onChange={(event) => setStep(event.target.value)}
                placeholder={stepUnit === 'price' ? '1.5' : '150'}
                className="ticket-input font-mono"
              />
            </label>
            <div className="ticket-field">
              <span>
                <TerminalText label={'Step unit'} />
              </span>
              {segmented('Grid step unit', ['price', 'points'], stepUnit, setStepUnit, {
                price: 'Price',
                points: 'Points',
              })}
            </div>
          </div>
          <div className="ticket-grid-row">
            <label className="ticket-field">
              <span>
                <TerminalText label={lotMode === 'multiply' ? 'x lot' : '+ lot'} />
              </span>
              <ControlInput
                aria-label="Grid lot multiplier"
                type="number"
                min={0}
                step="any"
                value={factor}
                onChange={(event) => setFactor(event.target.value)}
                className="ticket-input font-mono"
              />
            </label>
            <div className="ticket-field">
              <span>
                <TerminalText label={'Lot scaling'} />
              </span>
              {segmented(
                'Grid lot scaling',
                ['multiply', 'add'],
                lotMode,
                (value) => {
                  setLotMode(value);
                  setFactor(value === 'multiply' ? '1' : '0');
                },
                { multiply: 'Multiply', add: 'Add' },
              )}
            </div>
          </div>
          {(
            [
              ['SL', 'Grid stop loss', slMode, setSlMode, sl, setSl],
              ['TP', 'Grid take profit', tpMode, setTpMode, tp, setTp],
            ] as const
          ).map(([title, label, mode, setMode, value, setValue]) => (
            <div
              key={title}
              className="ticket-field"
            >
              <span>
                <TerminalText label={title} />
              </span>
              <div className="ticket-grid-bracket">
                {segmented(`${label} mode`, BRACKET_MODES, mode, setMode, BRACKET_LABELS)}
                {mode !== 'none' && (
                  <ControlInput
                    aria-label={label}
                    type="number"
                    step="any"
                    min={0}
                    value={value}
                    onChange={(event) => setValue(event.target.value)}
                    placeholder={mode === 'price' ? text('Price') : '1.5'}
                    className="ticket-input font-mono"
                  />
                )}
              </div>
            </div>
          ))}
          {plan && !plan.ok && (
            <p
              role="alert"
              className="ticket-inline-error"
            >
              {text(plan.error)}
            </p>
          )}
          {plan?.ok && (
            <>
              <ol
                aria-label="Grid preview"
                className="ticket-grid-preview"
              >
                {plan.legs.map((leg) => (
                  <li
                    key={leg.index}
                    className="ticket-grid-leg font-mono"
                  >
                    <span>#{leg.index + 1}</span>
                    <span
                      className="ticket-grid-kind"
                      data-kind={leg.kind.toLowerCase()}
                    >
                      {text(leg.kind.toLowerCase())}
                    </span>
                    <span>{chart(leg.price)}</span>
                    <span>{leg.lots}</span>
                    <span className="text-sell">{chart(leg.stopLoss)}</span>
                    <span className="text-buy">{chart(leg.takeProfit)}</span>
                  </li>
                ))}
              </ol>
              <div className="ticket-summary-row ticket-grid-total">
                <span>
                  <TerminalText label={'Total'} />
                </span>
                <span className="font-mono">
                  {plan.totalLots} <TerminalText label={'lots'} /> · {text('avg')}{' '}
                  {chart(plan.averageEntry)}
                  {plan.totalRisk != null ? ` · ${text('risk')} ${plan.totalRisk}` : ''}
                </span>
              </div>
            </>
          )}
          <ControlButton
            type="button"
            disabled={disabled || busy || !plan?.ok}
            aria-label={`Place ${side.toLowerCase()} grid`}
            className="ticket-submit"
            onClick={() => void place()}
          >
            {busy
              ? text('Placing…')
              : `${text(side === 'BUY' ? 'Place buy grid' : 'Place sell grid')}${plan?.ok ? ` · ${plan.legs.length}` : ''}`}
          </ControlButton>
          {status && (
            <p
              aria-live="polite"
              className={status.ok ? 'ticket-hint' : 'ticket-inline-error'}
            >
              {status.message}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
