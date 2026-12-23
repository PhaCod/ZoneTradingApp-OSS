import { ArrowDown, ArrowUp, Minus, Plus, Trash2, Zap } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useSymbolPriceOffset } from '../../../hooks/useSymbolPriceOffset.ts';
import { createUuid } from '../../../lib/createUuid.ts';
import { cn } from '../../../lib/utils.ts';
import {
  placeBatch,
  replayExecutionPort,
  type BatchResult,
  type ClusterPosition,
  type ExecutionPort,
} from '../../../services/orderBatch.ts';
import {
  validReplayQuote,
  type PartialTakeProfit,
  type ReplayOrderKind,
  type ReplayQuote,
  type ReplaySide,
} from '../../../services/replayBroker.ts';
import {
  canEditReplaySession,
  placeReplayOrderAsync,
  useReplayTradingStore,
  type ReplayOrderInput,
} from '../../../services/replayTradingStore.ts';
import type { Symbol } from '../../../services/schemas.ts';
import { ClusterActions } from '../cluster-actions/ClusterActions.tsx';
import { GridOrderSection } from '../grid-order-section/GridOrderSection.tsx';
import { RiskSizingField } from '../risk-sizing-field/RiskSizingField.tsx';
import { smartBrokerPrice } from '../smartPrice.ts';
import { getPipDigits } from '../utils.ts';
import { replayInstrument } from './helpers.ts';
import {
  registerQuickOrderTicket,
  type QuickOrderRequest,
} from '../chart-quick-order/quickOrder.ts';
import './order-ticket.css';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { marketSourceLabel, marketSymbolCode } from '../../../../market-data/source.ts';
import { NotchedSlider } from '../../../../../shared/ui/index.ts';
import { Tooltip } from '../../../../../shared/ui/tooltip/Tooltip.tsx';
const fieldClass = 'ticket-input font-mono';
type TicketKind = ReplayOrderKind;
const KINDS: readonly TicketKind[] = ['MARKET', 'LIMIT', 'STOP'];
/** Shorthand prices resolve above the quote for buy stops / sell limits. */
const entryHigherPreferred = (kind: TicketKind, side: ReplaySide) =>
  kind === 'STOP' ? side === 'BUY' : kind === 'LIMIT' ? side === 'SELL' : side === 'SELL';

const QUICK_LOTS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5] as const;

type TicketProps = {
  symbol: string;
  symbolInfo?: Symbol;
  enabled?: boolean;
  targetControl?: ReactNode;
  execution?: {
    quote?: ReplayQuote;
    ready: boolean;
    currency: string;
    label: string;
    error?: string | null;
    submit: (input: ReplayOrderInput) => Promise<unknown>;
    /** Sequential grid placement; live/paper wrappers confirm every batch first. */
    submitBatch?: (inputs: ReplayOrderInput[]) => Promise<BatchResult>;
    /** Open positions of this symbol for cluster actions. */
    positions?: readonly ClusterPosition[];
    port?: ExecutionPort | null;
    oneClick?: boolean;
    onToggleOneClick?: () => void;
  };
};
export function ReplayOrderTicket(props: Omit<TicketProps, 'execution'>) {
  return <OrderTicket {...props} />;
}
export function OrderTicket({
  symbol,
  symbolInfo,
  enabled = true,
  targetControl,
  execution,
}: TicketProps) {
  const text = useTerminalText();
  const priceOffset = useSymbolPriceOffset(symbol);
  const broker = useReplayTradingStore();
  const session = broker.sessions.find((s) => s.id === broker.activeId);
  const quote = execution ? execution.quote : session?.book.quotes[symbol];
  const mode = execution
    ? execution.label === 'Paper trading'
      ? 'Paper'
      : 'Live'
    : 'Replay';
  const instrument = replayInstrument(symbolInfo, symbol);
  const displaySymbol = marketSymbolCode(symbol);
  const sourceLabel = symbolInfo
    ? marketSourceLabel(symbolInfo.source, symbolInfo.server, symbolInfo.sourceLabel)
    : '';
  const digits = getPipDigits(symbolInfo, symbol);
  const tickSize = instrument?.tickSize ?? 10 ** -digits;
  const [quantity, setQuantity] = useState('0.1');
  const [side, setSide] = useState<ReplaySide>('BUY');
  const [kind, setKind] = useState<TicketKind>('MARKET');
  const [entry, setEntry] = useState('');
  const [sl, setSl] = useState('');
  const [tp, setTp] = useState('');
  const [partialTakeProfits, setPartialTakeProfits] = useState<
    Array<Omit<PartialTakeProfit, 'price'> & { price: string }>
  >([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => {
    setEntry('');
    setSl('');
    setTp('');
    setPartialTakeProfits([]);
    setError(null);
    setMessage('');
  }, [symbol, priceOffset]);
  const ready =
    enabled &&
    !!instrument &&
    (execution ? execution.ready : canEditReplaySession(session)) &&
    validReplayQuote(quote) &&
    !submitting;
  const send = async () => {
    if (submitting) {
      return;
    }
    setSubmitting(true);
    try {
      if (!enabled || !instrument) {
        throw new Error('Include this chart in the backtest before placing an order.');
      }
      const quantityValue = Number(quantity);
      if (
        !Number.isFinite(quantityValue) ||
        quantityValue < instrument.minLot ||
        quantityValue > instrument.maxLot
      ) {
        throw new Error(
          `Volume must be between ${instrument.minLot} and ${instrument.maxLot} lots.`,
        );
      }
      const current = side === 'BUY' ? quote?.ask : quote?.bid;
      if (kind !== 'MARKET' && !current) {
        throw new Error('A live price is required for smart entry conversion.');
      }
      const requestedPrice =
        kind === 'MARKET'
          ? undefined
          : smartBrokerPrice(
              entry,
              current ?? 0,
              entryHigherPreferred(kind, side),
              digits,
              tickSize,
              priceOffset,
            );
      const orderKind: ReplayOrderKind = kind;
      const entryPrice = orderKind === 'MARKET' ? undefined : requestedPrice;
      const stopLoss = sl.trim()
        ? smartBrokerPrice(sl, current, side === 'SELL', digits, tickSize, priceOffset)
        : null;
      const takeProfit = tp.trim()
        ? smartBrokerPrice(tp, current, side === 'BUY', digits, tickSize, priceOffset)
        : null;
      if (kind !== 'MARKET' && !requestedPrice) {
        throw new Error('Enter an absolute price or smart value such as 49.');
      }
      if ((sl.trim() && !stopLoss) || (tp.trim() && !takeProfit)) {
        throw new Error('SL and TP must be valid prices or smart values.');
      }
      const targets = partialTakeProfits.map((target) => ({
        ...target,
        price: smartBrokerPrice(
          String(target.price),
          current,
          side === 'BUY',
          digits,
          tickSize,
          priceOffset,
        ),
      }));
      if (
        targets.some(
          (target) =>
            !target.price || !Number.isFinite(target.quantity) || target.quantity <= 0,
        )
      ) {
        throw new Error('Partial TP levels must contain valid price and lots.');
      }
      await (execution?.submit ?? placeReplayOrderAsync)({
        instrument,
        side,
        kind: orderKind,
        quantity: quantityValue,
        price: entryPrice,
        stopLoss,
        takeProfit,
        partialTakeProfits: targets.length ? targets : undefined,
      });
      setError(null);
      setMessage(
        `${side} ${quantity} ${symbol} ${orderKind === 'MARKET' ? 'filled' : `${orderKind.toLowerCase()} placed`}`,
      );
    } catch (e) {
      setMessage('');
      setError(e instanceof Error ? e.message : 'Order failed');
    } finally {
      setSubmitting(false);
    }
  };
  // Chart quick orders (right-click menu, price-scale "+") use this ticket's
  // lots and one-click setting; its submit owns review, account and route checks.
  const placeQuick = async ({
    side: orderSide,
    kind: orderKind,
    price,
  }: QuickOrderRequest) => {
    if (submitting) {
      throw new Error('Another order is being sent.');
    }
    if (!enabled || !instrument) {
      throw new Error('Include this chart in the backtest before placing an order.');
    }
    const quantityValue = Number(quantity);
    if (
      !Number.isFinite(quantityValue) ||
      quantityValue < instrument.minLot ||
      quantityValue > instrument.maxLot
    ) {
      throw new Error(
        `Volume must be between ${instrument.minLot} and ${instrument.maxLot} lots.`,
      );
    }
    const step = instrument.tickSize || tickSize;
    const rounded = Number((Math.round(price / step) * step).toFixed(digits));
    setSide(orderSide);
    setKind(orderKind);
    setEntry((rounded + priceOffset).toFixed(digits));
    setSubmitting(true);
    try {
      await (execution?.submit ?? placeReplayOrderAsync)({
        instrument,
        side: orderSide,
        kind: orderKind,
        quantity: quantityValue,
        price: rounded,
        stopLoss: null,
        takeProfit: null,
      });
      setError(null);
      setMessage(`${orderSide} ${quantity} ${symbol} ${orderKind.toLowerCase()} placed`);
    } catch (e) {
      setMessage('');
      setError(e instanceof Error ? e.message : 'Order failed');
      throw e;
    } finally {
      setSubmitting(false);
    }
  };
  const quick = useRef({ placeQuick, quantity, oneClick: !!execution?.oneClick });
  quick.current = { placeQuick, quantity, oneClick: !!execution?.oneClick };
  useEffect(
    () =>
      registerQuickOrderTicket(symbol, {
        place: (request) => quick.current.placeQuick(request),
        settings: () => ({
          quantity: quick.current.quantity,
          oneClick: quick.current.oneClick,
        }),
      }),
    [symbol],
  );
  // Quick lots: presets the symbol's volume limits allow, snapped to its lot step.
  const quickLots = QUICK_LOTS.filter(
    (lots) =>
      !instrument ||
      (lots >= instrument.minLot - 1e-9 && lots <= instrument.maxLot + 1e-9),
  );
  const nudgeVolume = (direction: -1 | 1) => {
    if (!instrument) {
      return;
    }
    const value =
      Math.round(
        (Number(quantity) || instrument.minLot) / instrument.lotStep + direction,
      ) * instrument.lotStep;
    setQuantity(
      String(
        Number(
          Math.min(instrument.maxLot, Math.max(instrument.minLot, value)).toFixed(8),
        ),
      ),
    );
  };
  const current = side === 'BUY' ? quote?.ask : quote?.bid;
  const convert = (value: string, higher: boolean) =>
    smartBrokerPrice(value, current, higher, digits, tickSize, priceOffset);
  const requested =
    kind === 'MARKET' ? 0 : convert(entry, entryHigherPreferred(kind, side));
  const price = kind === 'MARKET' ? current : requested;
  const stopPrice = sl.trim() ? convert(sl, side === 'SELL') : 0;
  const pnlAt = (value: string, higher: boolean) => {
    const level = value.trim() ? convert(value, higher) : 0;

    return price && level && instrument
      ? (level - price) *
          (side === 'BUY' ? 1 : -1) *
          Number(quantity) *
          instrument.valuePerPrice
      : null;
  };
  const currency = execution?.currency ?? session?.settings.currency ?? 'USD';
  const replayPort = useMemo(
    () => (execution ? null : replayExecutionPort(symbol)),
    [execution, symbol],
  );
  const clusterPositions = execution
    ? (execution.positions ?? [])
    : (session?.book.positions.filter((position) => position.symbol === symbol) ?? []);
  const clusterPort = execution
    ? (execution.port ?? null)
    : canEditReplaySession(session) && enabled
      ? replayPort
      : null;
  const submitBatch =
    execution?.submitBatch ??
    ((inputs: ReplayOrderInput[]) =>
      replayPort
        ? placeBatch(replayPort, inputs)
        : Promise.reject(new Error('Order failed')));
  const volumeValue = Number(quantity);

  return (
    <form
      aria-label={`${displaySymbol} ${mode.toLowerCase()} order ticket`}
      className="terminal-order-ticket"
      data-side={side.toLowerCase()}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <div className="ticket-header">
        <div className="ticket-symbol-identity">
          <strong className="ticket-symbol">{displaySymbol}</strong>
          {sourceLabel && (
            <Tooltip
              content={sourceLabel}
              inline
            >
              <span className="ticket-source">
                {symbolInfo?.logoUrl && (
                  <img
                    src={symbolInfo.logoUrl}
                    alt=""
                    referrerPolicy="no-referrer"
                  />
                )}
                <span>{sourceLabel}</span>
              </span>
            </Tooltip>
          )}
        </div>
        <div className="ticket-header-actions">
          {execution?.onToggleOneClick && (
            <ControlButton
              type="button"
              aria-pressed={execution.oneClick}
              aria-label={text('One-click market orders')}
              onClick={execution.onToggleOneClick}
              className={cn(
                'ticket-one-click',
                execution.oneClick
                  ? 'border-buy/50 bg-buy/10 text-buy'
                  : 'border-border bg-secondary/40 text-muted-foreground hover:bg-secondary hover:text-foreground',
              )}
              title={text(
                execution.oneClick
                  ? 'Market orders send immediately'
                  : 'Require confirmation for market orders',
              )}
            >
              <Zap
                size={12}
                aria-hidden="true"
              />
              <span>1-click</span>
              <span className="ticket-one-click-state">
                <TerminalText label={execution.oneClick ? 'On' : 'Off'} />
              </span>
            </ControlButton>
          )}
          {!targetControl && (
            <span className="ticket-mode">{execution?.label ?? 'Replay order'}</span>
          )}
        </div>
      </div>
      {targetControl && <div className="ticket-targets">{targetControl}</div>}
      <div className="ticket-content">
        <div
          className="ticket-quotes"
          role="group"
          aria-label={text('Replay order side')}
        >
          {(['BUY', 'SELL'] as const).map((value) => (
            <ControlButton
              key={value}
              type="button"
              aria-pressed={side === value}
              data-side={value.toLowerCase()}
              aria-label={`${value === 'BUY' ? 'Buy' : 'Sell'} side`}
              onClick={() => setSide(value)}
              className={cn(
                'ticket-quote',
                side === value
                  ? value === 'BUY'
                    ? 'border-buy/60 bg-buy/5 text-buy'
                    : 'border-sell/60 bg-sell/5 text-sell'
                  : 'border-border text-muted-foreground hover:bg-secondary',
              )}
            >
              <span className="ticket-quote-label">
                {value === 'BUY' ? (
                  <ArrowUp className="h-3 w-3" />
                ) : (
                  <ArrowDown className="h-3 w-3" />
                )}
                <TerminalText label={value === 'BUY' ? 'Buy / Ask' : 'Sell / Bid'} />
              </span>
              <span className="ticket-quote-price font-mono">
                {quote
                  ? ((value === 'BUY' ? quote.ask : quote.bid) + priceOffset).toFixed(
                      digits,
                    )
                  : '—'}
              </span>
            </ControlButton>
          ))}
        </div>
        <div className="ticket-spread">
          <span>
            <TerminalText label={execution ? 'Live spread' : 'Historical spread'} />
          </span>
          <span className="font-mono">
            {quote ? (quote.ask - quote.bid).toFixed(digits) : '—'}
          </span>
        </div>
        {!execution && quote?.fromBar && (
          <p
            className="ticket-hint"
            role="note"
          >
            <TerminalText label="No broker ticks this far back: orders fill on M1 candle prices (open, high/low, close) without spread." />
          </p>
        )}
        {priceOffset !== 0 && (
          <p className="ticket-hint">
            <TerminalText label={'Enter chart prices (offset'} />{' '}
            {priceOffset > 0 ? '+' : ''}
            {priceOffset}
            <TerminalText label={'). Orders convert to broker prices automatically.'} />
          </p>
        )}
        <div
          className="ticket-order-types"
          role="group"
          aria-label={text('Replay order type')}
        >
          {KINDS.map((value) => (
            <ControlButton
              key={value}
              type="button"
              aria-pressed={kind === value}
              onClick={() => setKind(value)}
              className={cn(
                'ticket-order-type',
                kind === value
                  ? 'bg-secondary text-foreground'
                  : 'text-muted-foreground hover:bg-secondary/50',
              )}
            >
              <TerminalText label={value.toLowerCase()} />
            </ControlButton>
          ))}
        </div>
        <label className="ticket-field">
          <span className="ticket-field-label">
            <span>
              <TerminalText label={'Volume'} />
            </span>
            <span className="text-[10px]">
              <TerminalText label={'Lots'} />
            </span>
          </span>
          <span className="ticket-volume">
            <ControlButton
              type="button"
              aria-label={text('Decrease replay volume')}
              disabled={!instrument}
              onClick={() => nudgeVolume(-1)}
              className="ticket-volume-step"
            >
              <Minus className="h-3 w-3" />
            </ControlButton>
            <ControlInput
              aria-label={`${symbol} replay volume`}
              required
              type="number"
              min={instrument?.minLot ?? 0.01}
              max={instrument?.maxLot ?? 1000}
              step={instrument?.lotStep ?? 0.01}
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              className="ticket-volume-input font-mono"
            />
            <ControlButton
              type="button"
              aria-label={text('Increase replay volume')}
              disabled={!instrument}
              onClick={() => nudgeVolume(1)}
              className="ticket-volume-step"
            >
              <Plus className="h-3 w-3" />
            </ControlButton>
          </span>
        </label>
        {quickLots.length > 1 && (
          <NotchedSlider
            label={text('Quick lots')}
            hideLabel
            hideOutput
            className="ticket-quick-lots"
            notches={quickLots}
            value={Number.isFinite(volumeValue) ? volumeValue : 0}
            step={instrument?.lotStep ?? 0.01}
            format={(lots) => String(lots)}
            onChange={(lots) => setQuantity(String(lots))}
          />
        )}
        {kind !== 'MARKET' && (
          <label className="ticket-field">
            <span>
              <TerminalText label={'Entry price'} />
            </span>
            <ControlInput
              aria-label={text('Replay entry price')}
              required
              type="number"
              step="any"
              value={entry}
              onChange={(e) => setEntry(e.target.value)}
              placeholder="Price"
              className={fieldClass}
            />
            {entry && price ? (
              <span
                className="ticket-resolved-price font-mono"
                aria-label={text('Resolved entry price')}
              >
                <TerminalText label={'Chart'} /> {(price + priceOffset).toFixed(digits)}
              </span>
            ) : null}
          </label>
        )}
        <div className="ticket-protection">
          <label className="ticket-field">
            <span>
              <TerminalText label={'Stop loss'} />
            </span>
            <ControlInput
              aria-label={text('Replay stop loss')}
              type="number"
              step="any"
              value={sl}
              onChange={(e) => setSl(e.target.value)}
              placeholder="Optional"
              className={fieldClass}
            />
          </label>
          <label className="ticket-field">
            <span>
              <TerminalText label={'Take profit'} />
            </span>
            <ControlInput
              aria-label={text('Replay take profit')}
              type="number"
              step="any"
              value={tp}
              onChange={(e) => setTp(e.target.value)}
              placeholder="Optional"
              className={fieldClass}
            />
          </label>
        </div>
        <RiskSizingField
          side={side}
          entryPrice={price || undefined}
          stopLoss={stopPrice || undefined}
          lots={Number.isFinite(volumeValue) ? volumeValue : 0}
          instrument={instrument}
          currency={currency}
          commissionPerLotSide={
            execution ? 0 : (session?.settings.commissionPerLotSide ?? 0)
          }
          disabled={!enabled || !instrument}
          onLots={(lots) => setQuantity(String(lots))}
          onStopLoss={(stop) => setSl((stop + priceOffset).toFixed(digits))}
        />
        <div className="ticket-partials">
          <div className="ticket-section-heading">
            <span>
              <TerminalText label={'Partial take profits'} />
            </span>
            <ControlButton
              type="button"
              aria-label={text('Add TP')}
              className="ticket-add-tp"
              onClick={() =>
                setPartialTakeProfits((current) => [
                  ...current,
                  {
                    id: createUuid(),
                    price: '',
                    quantity: Math.max(
                      instrument?.minLot ?? 0.01,
                      Number(quantity) / (current.length + 2),
                    ),
                  },
                ])
              }
            >
              <Plus
                size={12}
                strokeWidth={1.7}
                aria-hidden="true"
              />
              <span>
                <TerminalText label={'Add TP'} />
              </span>
            </ControlButton>
          </div>
          {partialTakeProfits.map((target, index) => (
            <div
              key={target.id}
              className="ticket-partial-row"
            >
              <ControlInput
                aria-label={`TP${index + 1} price`}
                type="number"
                step="any"
                value={target.price}
                onChange={(event) =>
                  setPartialTakeProfits((current) =>
                    current.map((item) =>
                      item.id === target.id
                        ? { ...item, price: event.target.value }
                        : item,
                    ),
                  )
                }
                placeholder="Price"
                className={fieldClass}
              />
              <ControlInput
                aria-label={`TP${index + 1} lots`}
                type="number"
                value={target.quantity}
                min={instrument?.minLot}
                step={instrument?.lotStep}
                onChange={(event) =>
                  setPartialTakeProfits((current) =>
                    current.map((item) =>
                      item.id === target.id
                        ? { ...item, quantity: Number(event.target.value) }
                        : item,
                    ),
                  )
                }
                className={fieldClass}
              />
              <ControlButton
                type="button"
                aria-label={`Remove TP${index + 1}`}
                className="ticket-remove-tp"
                onClick={() =>
                  setPartialTakeProfits((current) =>
                    current.filter((item) => item.id !== target.id),
                  )
                }
              >
                <Trash2
                  size={13}
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
              </ControlButton>
            </div>
          ))}
        </div>
        {(sl || tp) && (
          <div className="ticket-summary">
            {[
              ['At SL', pnlAt(sl, side === 'SELL')],
              ['At TP', pnlAt(tp, side === 'BUY')],
            ].map(
              ([label, value]) =>
                typeof value === 'number' &&
                Number.isFinite(value) && (
                  <div
                    key={String(label)}
                    className="ticket-summary-row"
                  >
                    <span>{label}</span>
                    <span
                      className={cn('font-mono', value < 0 ? 'text-sell' : 'text-buy')}
                    >
                      {value.toFixed(2)} {currency}
                    </span>
                  </div>
                ),
            )}
          </div>
        )}
        <ControlButton
          type="submit"
          disabled={!ready}
          aria-label={`${mode} ${side.toLowerCase()} ${displaySymbol}`}
          className={cn(
            'ticket-submit',
            side === 'BUY'
              ? 'border-buy/50 bg-buy/10 text-buy hover:bg-buy/15'
              : 'border-sell/50 bg-sell/10 text-sell hover:bg-sell/15',
          )}
        >
          <TerminalText label={side === 'BUY' ? 'Buy' : 'Sell'} />{' '}
          <TerminalText label={kind.toLowerCase()} /> · {quantity}{' '}
          <TerminalText label={'lots'} />
        </ControlButton>
        {(error || (execution ? execution.error : broker.error)) && (
          <p
            role="alert"
            className="ticket-error"
          >
            {error ?? (execution ? execution.error : broker.error)}
            {!execution && broker.error && (
              <ControlButton
                type="button"
                onClick={() =>
                  useReplayTradingStore.setState((s) => ({
                    retry: s.retry + 1,
                  }))
                }
                className="ml-2 underline"
              >
                <TerminalText label={'Retry'} />
              </ControlButton>
            )}
          </p>
        )}
        <p
          aria-live="polite"
          className="ticket-hint ticket-status-hint"
        >
          <TerminalText
            label={
              message ||
              (!enabled
                ? 'Include the focused chart in the backtest to trade this symbol.'
                : !quote
                  ? execution
                    ? 'Waiting for live Bid/Ask.'
                    : 'Waiting for historical Bid/Ask at this replay time.'
                  : '')
            }
          />
        </p>
        <GridOrderSection
          side={side}
          instrument={instrument}
          quote={validReplayQuote(quote) ? quote : undefined}
          baseLots={Number.isFinite(volumeValue) ? volumeValue : 0}
          digits={digits}
          priceOffset={priceOffset}
          disabled={!ready}
          onPlace={submitBatch}
        />
        <ClusterActions
          symbol={symbol}
          positions={clusterPositions}
          quote={validReplayQuote(quote) ? quote : undefined}
          currency={currency}
          digits={digits}
          priceOffset={priceOffset}
          stopsLevel={symbolInfo?.stopsLevel ?? 0}
          exitCommissionPerLotSide={
            execution ? 0 : (session?.settings.commissionPerLotSide ?? 0)
          }
          port={clusterPort}
          disabled={!enabled || (execution ? !execution.ready : false)}
        />
      </div>
    </form>
  );
}
