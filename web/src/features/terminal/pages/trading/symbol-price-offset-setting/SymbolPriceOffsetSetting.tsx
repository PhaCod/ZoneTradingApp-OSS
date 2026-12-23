import { useEffect, useState } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useSymbolPriceOffset } from '../../../hooks/useSymbolPriceOffset.ts';
import {
  parsePriceOffset,
  saveSymbolPriceOffset,
} from '../../../services/symbolPriceOffsets.ts';
import { CHART_CONTROL } from '../chartControlStyles.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

export function SymbolPriceOffsetSetting({
  symbol,
  price,
  digits = 2,
}: {
  symbol: string;
  price?: number;
  digits?: number;
}) {
  const offset = useSymbolPriceOffset(symbol);
  const [draft, setDraft] = useState(String(offset));
  const [error, setError] = useState('');
  useEffect(() => {
    setDraft(String(offset));
    setError('');
  }, [offset, symbol]);
  const parsed = parsePriceOffset(draft);
  const save = (value: number) => {
    try {
      saveSymbolPriceOffset(symbol, value);
      setDraft(String(value));
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save price offset.');
    }
  };

  return (
    <div className="space-y-2 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          htmlFor={`price-offset-${symbol}`}
          className="text-xs"
        >
          {symbol} <TerminalText label={'price offset'} />
        </label>
        <form
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (parsed != null) {
              save(parsed);
            }
          }}
        >
          <ControlInput
            id={`price-offset-${symbol}`}
            aria-label={`Price offset for ${symbol}`}
            type="text"
            inputMode="decimal"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setError('');
            }}
            aria-invalid={parsed == null}
            placeholder="+0.00 / -0.00"
            className="h-8 w-28 rounded-md border border-border bg-background px-2 text-xs tabular-nums outline-none focus:border-primary"
          />
          <ControlButton
            type="submit"
            className={CHART_CONTROL}
            disabled={parsed == null || parsed === offset}
          >
            <TerminalText label={'Apply'} />
          </ControlButton>
          <ControlButton
            type="button"
            className={CHART_CONTROL}
            disabled={offset === 0 && draft === '0'}
            onClick={() => save(0)}
          >
            <TerminalText label={'Reset offset'} />
          </ControlButton>
        </form>
      </div>
      <p className="text-[11px] leading-4 text-muted-foreground">
        <TerminalText
          label={
            "Chart price = broker price + offset. Shared across this symbol's timeframes and panes. Enter chart prices in order tickets; orders convert to broker prices automatically."
          }
        />
      </p>
      {price != null && Number.isFinite(price) && parsed != null && (
        <p
          aria-label="Price offset preview"
          className="text-[11px] tabular-nums"
        >
          <TerminalText label={'Broker'} /> {price.toFixed(digits)}{' '}
          <TerminalText label={'→ Chart'} /> {(price + parsed).toFixed(digits)}
        </p>
      )}
      <p className="text-[11px] leading-4 text-muted-foreground">
        <TerminalText
          label={
            'Fixed adjustment in price units. Update it manually when the difference from your reference changes.'
          }
        />
      </p>
      {parsed == null && (
        <p className="text-[11px] text-destructive">
          <TerminalText label={'Enter a number such as +25 or -12.5.'} />
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="text-[11px] text-destructive"
        >
          <TerminalText label={error} />
        </p>
      )}
    </div>
  );
}
