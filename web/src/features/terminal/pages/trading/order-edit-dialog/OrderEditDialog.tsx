import { Plus, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import * as Dialog from '../../../../../shared/ui/dialog-parts/DialogParts.tsx';
import { useSymbolPriceOffset } from '../../../hooks/useSymbolPriceOffset.ts';
import { createUuid } from '../../../lib/createUuid.ts';
import { Tooltip } from '../../../../../shared/ui/index.ts';
import type { PartialTakeProfit, ReplayOrder } from '../../../services/replayBroker.ts';
import { orderPriceInput, smartBrokerPrice } from '../smartPrice.ts';
import { getPipDigits } from '../utils.ts';
import './order-edit-dialog.css';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

type Changes = {
  price?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  breakEvenTrigger?: number | null;
  partialTakeProfits?: PartialTakeProfit[];
};

export function OrderEditDialog({
  item,
  open,
  pending = false,
  partialAllowed = true,
  referencePrice,
  onOpenChange,
  onSave,
}: {
  item: ReplayOrder | null;
  open: boolean;
  pending?: boolean;
  partialAllowed?: boolean;
  referencePrice?: number;
  onOpenChange: (open: boolean) => void;
  onSave: (changes: Changes) => Promise<unknown>;
}) {
  const priceOffset = useSymbolPriceOffset(item?.symbol ?? '');
  const [entry, setEntry] = useState('');
  const [sl, setSl] = useState('');
  const [tp, setTp] = useState('');
  const [beTrigger, setBeTrigger] = useState('');
  const [targets, setTargets] = useState<
    Array<Omit<PartialTakeProfit, 'price'> & { price: string }>
  >([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!item || !open) {
      return;
    }
    setEntry(orderPriceInput(item.price, priceOffset));
    setSl(orderPriceInput(item.stopLoss, priceOffset));
    setTp(orderPriceInput(item.takeProfit, priceOffset));
    setBeTrigger(orderPriceInput(item.breakEvenTrigger, priceOffset));
    setTargets(
      (item.partialTakeProfits ?? []).map((target) => ({
        ...target,
        price: orderPriceInput(target.price, priceOffset),
      })),
    );
    setError('');
  }, [item, open, priceOffset]);
  const save = async () => {
    if (!item) {
      return;
    }
    const values = [
      entry,
      sl,
      tp,
      beTrigger,
      ...targets.flatMap((target) => [String(target.price), String(target.quantity)]),
    ];
    if (pending && !entry.trim()) {
      setError('Entry price is required.');

      return;
    }
    if (values.some((value) => value.trim() && !Number.isFinite(Number(value)))) {
      setError('Enter valid numeric values.');

      return;
    }
    if (targets.some((target) => target.quantity <= 0)) {
      setError('Quantities must be positive.');

      return;
    }
    const digits = getPipDigits(undefined, item.symbol);
    const tickSize = item.instrument.tickSize;
    const convert = (
      value: string,
      higherPreferred: boolean,
      original?: number | null,
    ) => {
      if (!value.trim()) {
        return null;
      }
      const converted = smartBrokerPrice(
        value,
        referencePrice,
        higherPreferred,
        digits,
        tickSize,
        priceOffset,
        original,
      );

      return converted || null;
    };
    const entryPrice = pending
      ? convert(
          entry,
          item.kind === 'STOP' ? item.side === 'BUY' : item.side === 'SELL',
          item.price,
        )
      : undefined;
    const stopLoss = convert(sl, item.side === 'SELL', item.stopLoss);
    const takeProfit = convert(tp, item.side === 'BUY', item.takeProfit);
    const originalEntry =
      item.price ??
      ('entryPrice' in item && typeof item.entryPrice === 'number'
        ? item.entryPrice
        : undefined);
    const breakEvenTrigger = beTrigger.trim()
      ? convert(beTrigger, item.side === 'BUY', item.breakEvenTrigger)
      : null;
    const convertedTargets = targets.map((target) => ({
      ...target,
      price:
        convert(
          String(target.price),
          item.side === 'BUY',
          item.partialTakeProfits?.find((original) => original.id === target.id)?.price,
        ) ?? 0,
    }));
    if (
      (pending && !entryPrice) ||
      (sl.trim() && !stopLoss) ||
      (tp.trim() && !takeProfit) ||
      (beTrigger.trim() && !breakEvenTrigger) ||
      convertedTargets.some((target) => !target.price)
    ) {
      setError('Enter valid absolute prices or smart values such as 49.');

      return;
    }
    if (
      breakEvenTrigger != null &&
      originalEntry != null &&
      (breakEvenTrigger - originalEntry) * (item.side === 'BUY' ? 1 : -1) <= 0
    ) {
      setError('BE trigger must be beyond the entry in the profitable direction.');

      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSave({
        ...(pending ? { price: entryPrice! } : {}),
        stopLoss,
        takeProfit,
        ...(breakEvenTrigger !== (item.breakEvenTrigger ?? null)
          ? { breakEvenTrigger }
          : {}),
        ...(partialAllowed ? { partialTakeProfits: convertedTargets } : {}),
      });
      onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to update order.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={onOpenChange}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/40" />
        <Dialog.Content className="order-edit-dialog">
          <div className="order-edit-header">
            <Dialog.Title className="order-edit-title">
              <TerminalText label={'Edit'} /> {item?.symbol ?? 'order'}
            </Dialog.Title>
            <Tooltip
              content="Close"
              placement="bottom"
              delay={180}
              closeDelay={0}
              offset={6}
              wrapTrigger
              triggerClassName="order-edit-icon-trigger"
            >
              <Dialog.Close asChild>
                <ControlButton
                  type="button"
                  aria-label="Close edit order"
                  className="order-edit-icon-button"
                >
                  <X
                    size={14}
                    strokeWidth={1.7}
                    aria-hidden="true"
                  />
                </ControlButton>
              </Dialog.Close>
            </Tooltip>
          </div>
          <Dialog.Description className="order-edit-description">
            {item ? `${item.side} ${item.kind} · ${item.quantity} lots` : ''}
          </Dialog.Description>
          <div className="order-edit-body">
            {priceOffset !== 0 && (
              <p className="order-edit-note">
                <TerminalText label={'Enter chart prices (offset'} />{' '}
                {priceOffset > 0 ? '+' : ''}
                {priceOffset}
                <TerminalText label={'). Converted to broker prices automatically.'} />
              </p>
            )}
            {pending && (
              <Field
                label="Entry price"
                value={entry}
                onChange={setEntry}
              />
            )}
            <div className="order-edit-fields">
              <Field
                label="Stop loss"
                value={sl}
                onChange={setSl}
                optional
              />
              <Field
                label="Take profit"
                value={tp}
                onChange={setTp}
                optional
              />
            </div>
            <Field
              label="BE trigger"
              value={beTrigger}
              onChange={setBeTrigger}
              optional
            />
            {partialAllowed && (
              <div className="order-edit-targets">
                <div className="order-edit-targets-header">
                  <span className="order-edit-section-title">
                    <TerminalText label={'Partial take profits'} />
                  </span>
                  <ControlButton
                    type="button"
                    className="order-edit-add"
                    onClick={() =>
                      setTargets((current) => [
                        ...current,
                        {
                          id: createUuid(),
                          price: orderPriceInput(
                            item?.price ??
                              (item && 'entryPrice' in item
                                ? Number(item.entryPrice)
                                : undefined) ??
                              referencePrice,
                            priceOffset,
                          ),
                          quantity: item?.instrument.minLot ?? 0.01,
                        },
                      ])
                    }
                  >
                    <Plus
                      size={13}
                      strokeWidth={1.7}
                      aria-hidden="true"
                    />
                    <TerminalText label={'Add TP'} />
                  </ControlButton>
                </div>
                {targets.map((target, index) => (
                  <div
                    key={target.id}
                    className="order-edit-target-row"
                  >
                    <Field
                      label={`TP ${index + 1} price`}
                      value={target.price}
                      onChange={(value) =>
                        setTargets((current) =>
                          current.map((entry) =>
                            entry.id === target.id ? { ...entry, price: value } : entry,
                          ),
                        )
                      }
                    />
                    <Field
                      label="Lots"
                      value={String(target.quantity)}
                      onChange={(value) =>
                        setTargets((current) =>
                          current.map((entry) =>
                            entry.id === target.id
                              ? { ...entry, quantity: Number(value) }
                              : entry,
                          ),
                        )
                      }
                    />
                    <Tooltip
                      content={`Remove TP ${index + 1}`}
                      placement="top"
                      delay={180}
                      closeDelay={0}
                      offset={6}
                      wrapTrigger
                      triggerClassName="order-edit-icon-trigger order-edit-remove-trigger"
                    >
                      <ControlButton
                        type="button"
                        aria-label={`Remove TP ${index + 1}`}
                        className="order-edit-icon-button order-edit-remove"
                        onClick={() =>
                          setTargets((current) =>
                            current.filter((entry) => entry.id !== target.id),
                          )
                        }
                      >
                        <Trash2
                          size={13}
                          strokeWidth={1.7}
                          aria-hidden="true"
                        />
                      </ControlButton>
                    </Tooltip>
                  </div>
                ))}
                {!targets.length && (
                  <p className="order-edit-note">
                    <TerminalText label={'No partial TP levels.'} />
                  </p>
                )}
              </div>
            )}
          </div>
          {error && (
            <p
              role="alert"
              className="order-edit-error"
            >
              <TerminalText label={error} />
            </p>
          )}
          <footer className="order-edit-footer">
            <ControlButton
              type="button"
              className="order-edit-cancel"
              onClick={() => onOpenChange(false)}
            >
              <TerminalText label={'Cancel'} />
            </ControlButton>
            <ControlButton
              type="button"
              disabled={busy}
              className="order-edit-save"
              onClick={() => void save()}
            >
              {busy ? 'Saving…' : 'Save changes'}
            </ControlButton>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Field({
  label,
  value,
  onChange,
  optional = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  optional?: boolean;
}) {
  return (
    <label className="order-edit-field">
      <span>{label}</span>
      <ControlInput
        aria-label={label}
        type="number"
        step="any"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={optional ? 'Optional' : 'Price'}
        className="order-edit-input"
      />
    </label>
  );
}
