import { useEffect, useState } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import * as DropdownMenu from '../../../../../shared/ui/menu-parts/MenuParts.tsx';
import type { ReplayOrder } from '../../../services/replayBroker.ts';
import { orderPriceInput, smartBrokerPrice } from '../smartPrice.ts';
import {
  configureTarget,
  remainingTargetLots,
  targetQuantity,
  type TargetChanges,
} from '../tradeTargets.ts';
import { getPipDigits } from '../utils.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
export function TPLevelSettings({
  item,
  price,
  partialId,
  disabled,
  live = false,
  executionMode,
  partialAllowed = true,
  priceOffset = 0,
  referencePrice,
  onApply,
}: {
  item: ReplayOrder;
  price: number;
  partialId?: string;
  disabled?: boolean;
  live?: boolean;
  executionMode?: 'paper' | 'live';
  partialAllowed?: boolean;
  priceOffset?: number;
  referencePrice?: number;
  onApply: (changes: TargetChanges) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'percent' | 'lots'>('percent');
  const [amount, setAmount] = useState('');
  const [level, setLevel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lots = remainingTargetLots(item, partialId);
  const percent = Number(((lots / item.quantity) * 100).toFixed(6));
  useEffect(() => {
    setLevel(orderPriceInput(price, priceOffset));
  }, [priceOffset]);
  const changeMode = (next: 'percent' | 'lots') => {
    const qty = targetQuantity(Number(amount), mode, item);
    setMode(next);
    setAmount(
      String(next === 'lots' ? qty : Number(((qty / item.quantity) * 100).toFixed(6))),
    );
  };
  const save = async () => {
    setBusy(true);
    try {
      const brokerPrice = smartBrokerPrice(
        level,
        referencePrice,
        item.side === 'BUY',
        getPipDigits(undefined, item.symbol),
        item.instrument.tickSize,
        priceOffset,
        price,
      );
      if (!brokerPrice) {
        throw new Error('Enter a valid chart price or smart value.');
      }
      await onApply(
        configureTarget(
          item,
          brokerPrice,
          targetQuantity(Number(amount), mode, item),
          partialId,
        ),
      );
      setOpen(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save TP.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <DropdownMenu.Root
      modal={false}
      open={open}
      onOpenChange={(value) => {
        if (busy) {
          return;
        }
        if (value) {
          setMode('percent');
          setAmount(String(percent));
          setLevel(orderPriceInput(price, priceOffset));
          setError('');
        }
        setOpen(value);
      }}
    >
      <DropdownMenu.Trigger
        type="button"
        disabled={disabled}
        aria-label={`${executionMode === 'paper' ? 'Paper' : live ? 'Live' : 'Replay'} TP settings ${item.id} ${partialId ?? 'final'}`}
        className="h-5 shrink-0 border-l border-border px-1.5 text-[9px] hover:bg-secondary disabled:opacity-40"
      >
        {percent}% · {lots} <TerminalText label={'lot'} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={5}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className="z-[100] w-64 space-y-2 rounded-sm border border-border bg-card p-3 text-xs"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div className="font-medium">
            <TerminalText label={'Take profit ·'} /> {item.symbol}
          </div>
          <label className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <TerminalText label={priceOffset ? 'Chart price' : 'Price'} />
            <ControlInput
              aria-label="TP target price"
              type="number"
              step="any"
              value={level}
              onChange={(event) => setLevel(event.target.value)}
              className="h-7 w-32 rounded-sm border border-border bg-background px-2 font-mono text-foreground"
            />
          </label>
          <div className="grid grid-cols-2 gap-1 rounded-sm border border-border p-0.5">
            {(['percent', 'lots'] as const).map((value) => (
              <ControlButton
                type="button"
                key={value}
                aria-pressed={mode === value}
                disabled={!partialAllowed}
                onClick={() => changeMode(value)}
                className={`h-6 rounded-sm text-[11px] ${mode === value ? 'bg-secondary text-foreground' : 'text-muted-foreground'}`}
              >
                <TerminalText label={value === 'percent' ? 'Percent (%)' : 'Lots'} />
              </ControlButton>
            ))}
          </div>
          <label className="flex items-center justify-between text-[11px] text-muted-foreground">
            <TerminalText label={'Close'} />
            <ControlInput
              aria-label="TP close amount"
              disabled={!partialAllowed}
              type="number"
              min={mode === 'lots' ? item.instrument.minLot : 0.000001}
              max={mode === 'lots' ? item.quantity : 100}
              step={mode === 'lots' ? item.instrument.lotStep : 'any'}
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              className="h-7 w-32 rounded-sm border border-border bg-background px-2 font-mono text-foreground"
            />
          </label>
          <p className="text-[10px] text-muted-foreground">
            {targetQuantity(Number(amount), mode, item)} <TerminalText label={'of'} />{' '}
            {item.quantity} <TerminalText label={'lots'} />
            {live ? ' · Partial TP needs the bridge running.' : ''}
          </p>
          {error && (
            <p
              role="alert"
              className="text-[10px] text-destructive"
            >
              <TerminalText label={error} />
            </p>
          )}
          <ControlButton
            type="button"
            disabled={busy || disabled}
            onClick={() => void save()}
            className="h-7 w-full rounded-sm border border-border bg-secondary text-[11px] disabled:opacity-40"
          >
            <TerminalText label={'Save TP'} />
          </ControlButton>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
